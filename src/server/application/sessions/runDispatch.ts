import { randomUUID } from "node:crypto";
import { APPROVAL_ERROR_CODES, SESSION_ERROR_CODES, type EvidenceRef } from "../../../shared/contracts/index.js";
import { isTerminalTask } from "../../domain/tasks/taskRules.js";
import { findSnapshot } from "../../infrastructure/sqlite/agentRepository.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { findTask } from "../../infrastructure/sqlite/taskRepository.js";
import type { EnforceOutcome } from "../permissions/authorization.js";
import type { Tx } from "../unitOfWork.js";
import type { SessionCommandDeps } from "./sessionCommands.js";
import { checkRuntime, recordSessionStart } from "./sessionStartup.js";
import { ownerEvidence, type SessionEventContext } from "./sessionSupport.js";

/** What a run asks of MOD-05 for one node: ids only. The agent is the run's SNAPSHOT, never the agent as it is now. */
export type RunSessionRequest = {
  runId: string;
  nodeId: string;
  taskId: string;
  projectId: string;
  agentId: string;
  agentSnapshotId: string;
};

export type RunSessionOutcome =
  | { kind: "started"; sessionId: string; evidence: EvidenceRef[] }
  | { kind: "approval"; approvalId: string }
  | { kind: "refused"; code: string };

const refused = (code: string): RunSessionOutcome => ({ kind: "refused", code });

/** The stable MOD-09 code of an enforcement that did not grant. */
function codeOfBlock(outcome: Exclude<EnforceOutcome, { kind: "granted" | "approval" }>): string {
  switch (outcome.kind) {
    case "refused":
      return outcome.code;
    case "invalid":
      return SESSION_ERROR_CODES.linkInvalid;
    case "limit":
      return APPROVAL_ERROR_CODES.tooManyPending;
    case "persistence":
      return outcome.stage === "audit" ? APPROVAL_ERROR_CODES.auditPersistenceFailed : APPROVAL_ERROR_CODES.approvalNotPersisted;
    case "run_policy_not_confirmed":
      return APPROVAL_ERROR_CODES.runPolicyNotConfirmed;
  }
}

/**
 * The dispatch of a run's node: an internal function (no route, no command) that starts a session through the same
 * path as `session.start` (workspace enforcement, session row, history, SessionCreated, pending start for the
 * supervisor) but for the run's agent snapshot and with the real `runId`, so MOD-09 gates it on the run's confirmed
 * policy. Unlike `session.start` it may leave an approval pending: the caller then waits and asks again.
 */
export function createRunDispatch(deps: SessionCommandDeps): {
  startForRun(tx: Tx, ctx: SessionEventContext, request: RunSessionRequest): RunSessionOutcome;
} {
  const { port, supervisor, authorization } = deps;
  return {
    startForRun: (tx, ctx, request) => {
      if (port.unavailable !== undefined) return refused(port.unavailable.code);
      const snapshot = findSnapshot(tx.db, request.agentSnapshotId);
      if (snapshot === undefined || snapshot.agentId !== request.agentId) return refused(SESSION_ERROR_CODES.linkInvalid);
      const runtimeFailure = checkRuntime(tx.db, snapshot.runtimeId);
      if (runtimeFailure !== undefined && !runtimeFailure.ok) return refused(runtimeFailure.error.code);
      const project = getProject(tx.db, request.projectId);
      if (project === undefined || project.lifecycle === "archived") return refused(SESSION_ERROR_CODES.linkInvalid);
      const task = findTask(tx.db, request.taskId);
      if (task === undefined || task.projectId !== project.projectId || isTerminalTask(task.lifecycle)) {
        return refused(SESSION_ERROR_CODES.linkInvalid);
      }

      const sessionId = randomUUID();
      const authorized = authorization.enforce(
        tx,
        ctx,
        {
          projectId: project.projectId,
          requestedPath: ".",
          action: "write",
          auditSessionId: sessionId,
          agentId: request.agentId,
          runId: request.runId,
        },
        { approvals: true },
      );
      if (authorized.kind === "approval") return { kind: "approval", approvalId: authorized.approval.approvalId };
      if (authorized.kind !== "granted") return refused(codeOfBlock(authorized));
      const cwd = authorized.check?.canonicalPath;
      if (cwd === undefined || authorized.check?.insideWorkspace !== true) return refused(SESSION_ERROR_CODES.workspaceBlocked);

      recordSessionStart(tx, ctx, supervisor, {
        sessionId,
        runtimeId: snapshot.runtimeId,
        projectId: project.projectId,
        agentId: request.agentId,
        agentSnapshotId: snapshot.snapshotId,
        taskId: request.taskId,
        runId: request.runId,
        cwd,
        ...(authorized.check.workspaceRoot === "" ? {} : { workspaceRoot: authorized.check.workspaceRoot }),
        agent: {
          snapshotId: snapshot.snapshotId,
          name: snapshot.name,
          instructions: snapshot.instructions,
          ...(snapshot.model === undefined ? {} : { model: snapshot.model }),
        },
      });
      return { kind: "started", sessionId, evidence: [ownerEvidence(ctx.now())] };
    },
  };
}
