import {
  APPROVAL_ERROR_CODES,
  CAPABILITY_NAMES,
  RUNTIME_ERROR_CODES,
  SESSION_ERROR_CODES,
  SESSION_EVENT_TYPES,
} from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";
import { insertHistory, insertSession } from "../../infrastructure/sqlite/sessionRepository.js";
import type { CommandFailure } from "../commands.js";
import type { EnforceOutcome } from "../permissions/authorization.js";
import type { Tx } from "../unitOfWork.js";
import type { SessionStartRequest } from "./runtimePort.js";
import { appendSessionEvent, ownerEvidence, sessionFailure, type SessionEventContext } from "./sessionSupport.js";
import type { SessionSupervisor } from "./sessionSupervisor.js";

/** Runtime gates of `session.start`: exists -> ready -> start/output/stop capability verified. */
export function checkRuntime(db: Db, runtimeId: string): CommandFailure | undefined {
  const runtime = findRuntime(db, runtimeId);
  if (runtime === undefined) {
    return sessionFailure(RUNTIME_ERROR_CODES.notFound, "Runtime not found", runtimeId);
  }
  if (runtime.lifecycle !== "ready") {
    const why = runtime.reason === null ? "" : ` ${runtime.reason.message}`;
    return sessionFailure(
      SESSION_ERROR_CODES.runtimeNotReady,
      `The runtime is ${runtime.lifecycle}, not ready.${why}`,
      runtime.runtimeId,
    );
  }
  const capabilities = latestCapabilities(db, runtime.runtimeId).states;
  for (const name of CAPABILITY_NAMES) {
    if (capabilities[name] === "unsupported") {
      return sessionFailure(
        SESSION_ERROR_CODES.startCapabilityUnsupported,
        `The runtime does not support "${name}", which a session needs`,
        runtime.runtimeId,
      );
    }
    if (capabilities[name] === "unknown") {
      return sessionFailure(
        SESSION_ERROR_CODES.startCapabilityUnknown,
        `The runtime's "${name}" capability has not been verified`,
        runtime.runtimeId,
      );
    }
  }
  return undefined;
}

/** Why MOD-09 did not grant: its own stable code and, where there is one, the guard reason. */
export function blockedReason(outcome: EnforceOutcome): string {
  switch (outcome.kind) {
    case "refused":
      return `${outcome.decision.reason}, ${outcome.code}`;
    case "approval":
      return `${outcome.decision.reason}, ${APPROVAL_ERROR_CODES.approvalRequired}`;
    case "invalid":
      return outcome.message;
    case "limit":
      return APPROVAL_ERROR_CODES.tooManyPending;
    case "persistence":
      return outcome.stage === "audit" ? APPROVAL_ERROR_CODES.auditPersistenceFailed : APPROVAL_ERROR_CODES.approvalNotPersisted;
    case "run_policy_not_confirmed":
      return APPROVAL_ERROR_CODES.runPolicyNotConfirmed;
    case "granted":
      return "granted";
  }
}

export type SessionStartRecord = {
  sessionId: string;
  runtimeId: string;
  projectId: string;
  agentId?: string;
  agentSnapshotId?: string;
  taskId?: string;
  /** Set only by the run dispatch (an internal function); a browser request never reaches it. */
  runId?: string;
  cwd: string;
  workspaceRoot?: string;
  initialPrompt?: string;
  agent?: SessionStartRequest["agent"];
};

/**
 * The common tail of every session start, `session.start` and the dispatch of a run alike: the `creating` row, its
 * history, the SessionCreated event and the pending start the supervisor begins once this transaction commits.
 */
export function recordSessionStart(tx: Tx, ctx: SessionEventContext, supervisor: SessionSupervisor, start: SessionStartRecord): void {
  const at = ctx.now();
  insertSession(tx.db, {
    sessionId: start.sessionId,
    runtimeId: start.runtimeId,
    ...(start.agentId === undefined ? {} : { agentId: start.agentId }),
    ...(start.agentSnapshotId === undefined ? {} : { agentSnapshotId: start.agentSnapshotId }),
    projectId: start.projectId,
    ...(start.taskId === undefined ? {} : { taskId: start.taskId }),
    ...(start.runId === undefined ? {} : { runId: start.runId }),
    createdAt: at,
  });
  insertHistory(tx.db, {
    sessionId: start.sessionId,
    from: null,
    to: "creating",
    evidence: [ownerEvidence(at)],
    correlationId: ctx.correlationId,
    at,
  });
  appendSessionEvent(tx, ctx, start.sessionId, SESSION_EVENT_TYPES.created, {
    sessionId: start.sessionId,
    runtimeId: start.runtimeId,
    projectId: start.projectId,
    lifecycle: "creating",
    ...(start.agentId === undefined ? {} : { agentId: start.agentId }),
    ...(start.agentSnapshotId === undefined ? {} : { agentSnapshotId: start.agentSnapshotId }),
    ...(start.taskId === undefined ? {} : { taskId: start.taskId }),
    ...(start.runId === undefined ? {} : { runId: start.runId }),
  });
  supervisor.registerPendingStart(
    start.sessionId,
    {
      session: {
        sessionId: start.sessionId,
        runtimeId: start.runtimeId,
        projectId: start.projectId,
        ...(start.agentId === undefined ? {} : { agentId: start.agentId }),
        ...(start.taskId === undefined ? {} : { taskId: start.taskId }),
        ...(start.runId === undefined ? {} : { runId: start.runId }),
        correlationId: ctx.correlationId,
      },
      cwd: start.cwd,
      ...(start.workspaceRoot === undefined ? {} : { workspaceRoot: start.workspaceRoot }),
      ...(start.initialPrompt === undefined ? {} : { initialPrompt: start.initialPrompt }),
      ...(start.agent === undefined ? {} : { agent: start.agent }),
    },
    ctx.correlationId,
  );
}
