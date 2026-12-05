import { randomUUID } from "node:crypto";
import {
  APPROVAL_ERROR_CODES,
  archiveSessionPayloadSchema,
  CAPABILITY_NAMES,
  continueSessionPayloadSchema,
  RUNTIME_ERROR_CODES,
  renameSessionPayloadSchema,
  SESSION_ARCHIVE,
  SESSION_CONTINUE,
  SESSION_ERROR_CODES,
  SESSION_EVENT_TYPES,
  SESSION_RENAME,
  SESSION_START,
  SESSION_STOP,
  startSessionPayloadSchema,
  stopSessionPayloadSchema,
  type Session,
} from "../../../shared/contracts/index.js";
import { isArchivableLifecycle, isLiveLifecycle } from "../../domain/sessions/lifecycle.js";
import { isTerminalTask } from "../../domain/tasks/taskRules.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  findSession,
  insertHistory,
  insertSession,
  touchActivity,
  updateName,
} from "../../infrastructure/sqlite/sessionRepository.js";
import { findTask } from "../../infrastructure/sqlite/taskRepository.js";
import { createAgentSnapshot } from "../agents/agentSnapshots.js";
import { defineCommand, type Command, type CommandFailure, type CommandOutcome } from "../commands.js";
import type { AuthorizationService, EnforceOutcome } from "../permissions/authorization.js";
import { USER_ACTOR } from "../permissions/approvalSupport.js";
import type { SessionRuntimePort, SessionStartRequest } from "./runtimePort.js";
import {
  appendSessionEvent,
  applySessionTransition,
  loadSessionDto,
  ownerEvidence,
  sessionFailure,
  sessionNotFound,
} from "./sessionSupport.js";
import type { SessionSupervisor, StopOutcome } from "./sessionSupervisor.js";

export type SessionCommandDeps = {
  port: SessionRuntimePort;
  supervisor: SessionSupervisor;
  /** MOD-09 enforcement: the only way a session touches the workspace (decision audited, approvals single use). */
  authorization: Pick<AuthorizationService, "enforce">;
};

const linkInvalid = (message: string, entityId?: string): CommandFailure =>
  sessionFailure(SESSION_ERROR_CODES.linkInvalid, message, entityId);

/** Runtime gates of `session.start`: exists -> ready -> start/output/stop capability verified. */
function checkRuntime(db: Db, runtimeId: string): CommandFailure | undefined {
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
function blockedReason(outcome: EnforceOutcome): string {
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

type StopPrepared = { kind: "skipped" } | { kind: "outcome"; outcome: StopOutcome };
type SendPrepared = { kind: "skipped" } | { kind: "sent" } | { kind: "send_failed" };

export function createSessionCommands(deps: SessionCommandDeps): Command[] {
  const { port, supervisor, authorization } = deps;

  const start = defineCommand({
    name: SESSION_START,
    payloadSchema: startSessionPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<Session> => {
      if (port.unavailable !== undefined) {
        return sessionFailure(port.unavailable.code, port.unavailable.message, payload.runtimeId);
      }
      const runtimeFailure = checkRuntime(tx.db, payload.runtimeId);
      if (runtimeFailure !== undefined) return runtimeFailure;

      if (payload.runId !== undefined) {
        return linkInvalid("A run can only attach a session through its own owner, not from a browser request");
      }
      const agent = payload.agentId === undefined ? undefined : findAgent(tx.db, payload.agentId);
      if (payload.agentId !== undefined) {
        if (agent === undefined) return linkInvalid("Agent not found", payload.agentId);
        if (agent.lifecycle !== "active") return linkInvalid(`An agent that is ${agent.lifecycle} cannot start a session`, agent.agentId);
        if (agent.runtimeId !== payload.runtimeId) {
          return linkInvalid("The agent is configured for a different runtime", agent.agentId);
        }
      }

      if (payload.projectId === undefined) {
        return sessionFailure(
          SESSION_ERROR_CODES.projectRequired,
          "A session needs a project: its workspace is the working directory",
        );
      }
      const project = getProject(tx.db, payload.projectId);
      if (project === undefined || project.lifecycle === "archived") {
        return linkInvalid(project === undefined ? "Project not found" : "The project is archived", payload.projectId);
      }
      if (payload.taskId !== undefined) {
        const task = findTask(tx.db, payload.taskId);
        if (task === undefined) return linkInvalid("Task not found", payload.taskId);
        if (task.projectId !== project.projectId) return linkInvalid("The task belongs to a different project", task.taskId);
        if (isTerminalTask(task.lifecycle)) return linkInvalid(`The task is already ${task.lifecycle}`, task.taskId);
      }

      const sessionId = randomUUID();
      // MOD-09 enforcement (FR-042/FR-046): the decision to use the workspace is audited in this transaction. A
      // session start never waits for or consumes an approval: whatever would need one is refused.
      const authorized = authorization.enforce(
        tx,
        ctx,
        {
          projectId: project.projectId,
          requestedPath: ".",
          action: "write",
          requestedBy: USER_ACTOR,
          auditSessionId: sessionId,
          ...(payload.agentId === undefined ? {} : { agentId: payload.agentId }),
        },
        { approvals: false },
      );
      if (authorized.kind !== "granted") {
        return sessionFailure(
          SESSION_ERROR_CODES.workspaceBlocked,
          `The project's workspace cannot be used (${blockedReason(authorized)})`,
          project.projectId,
        );
      }
      const cwd = authorized.check?.canonicalPath;
      if (cwd === undefined || authorized.check?.insideWorkspace !== true) {
        return sessionFailure(
          SESSION_ERROR_CODES.workspaceBlocked,
          "The project's workspace cannot be used (the working directory is not verified inside the workspace)",
          project.projectId,
        );
      }
      let agentSpec: SessionStartRequest["agent"];
      let agentSnapshotId: string | undefined;
      if (agent !== undefined) {
        const snapshot = createAgentSnapshot(
          tx,
          { agentId: agent.agentId, runtimeEvidence: latestCapabilities(tx.db, payload.runtimeId).evidence },
          ctx,
        );
        if (snapshot.ok === false) return snapshot;
        agentSnapshotId = snapshot.data.snapshotId;
        agentSpec = {
          snapshotId: snapshot.data.snapshotId,
          name: snapshot.data.name,
          instructions: snapshot.data.instructions,
          ...(snapshot.data.model === undefined ? {} : { model: snapshot.data.model }),
        };
      }

      const at = ctx.now();
      insertSession(tx.db, {
        sessionId,
        runtimeId: payload.runtimeId,
        ...(payload.agentId === undefined ? {} : { agentId: payload.agentId }),
        ...(agentSnapshotId === undefined ? {} : { agentSnapshotId }),
        projectId: project.projectId,
        ...(payload.taskId === undefined ? {} : { taskId: payload.taskId }),
        createdAt: at,
      });
      insertHistory(tx.db, {
        sessionId,
        from: null,
        to: "creating",
        evidence: [ownerEvidence(at)],
        correlationId: ctx.correlationId,
        at,
      });
      appendSessionEvent(tx, ctx, sessionId, SESSION_EVENT_TYPES.created, {
        sessionId,
        runtimeId: payload.runtimeId,
        projectId: project.projectId,
        lifecycle: "creating",
        ...(payload.agentId === undefined ? {} : { agentId: payload.agentId }),
        ...(agentSnapshotId === undefined ? {} : { agentSnapshotId }),
        ...(payload.taskId === undefined ? {} : { taskId: payload.taskId }),
      });
      supervisor.registerPendingStart(
        sessionId,
        {
          session: {
            sessionId,
            runtimeId: payload.runtimeId,
            projectId: project.projectId,
            ...(payload.agentId === undefined ? {} : { agentId: payload.agentId }),
            ...(payload.taskId === undefined ? {} : { taskId: payload.taskId }),
            correlationId: ctx.correlationId,
          },
          cwd,
          ...(authorized.check.workspaceRoot === "" ? {} : { workspaceRoot: authorized.check.workspaceRoot }),
          ...(payload.initialPrompt === undefined ? {} : { initialPrompt: payload.initialPrompt }),
          ...(agentSpec === undefined ? {} : { agent: agentSpec }),
        },
        ctx.correlationId,
      );
      return { data: loadSessionDto(tx, sessionId) };
    },
  });

  const stop = defineCommand({
    name: SESSION_STOP,
    payloadSchema: stopSessionPayloadSchema,
    prepare: async (payload, { db, correlationId }): Promise<StopPrepared> => {
      const session = findSession(db, payload.sessionId);
      if (session === undefined || !isLiveLifecycle(session.lifecycle)) return { kind: "skipped" };
      return { kind: "outcome", outcome: await supervisor.stop(session.sessionId, "user_stop", correlationId) };
    },
    handler: (tx, payload, ctx, prepared): CommandOutcome<Session> => {
      const session = findSession(tx.db, payload.sessionId);
      if (session === undefined) return sessionNotFound(payload.sessionId);
      if (prepared.kind === "skipped" || prepared.outcome.kind === "not_live") {
        return sessionFailure(
          SESSION_ERROR_CODES.notLive,
          `The session is ${session.lifecycle} and has no live runtime to stop`,
          session.sessionId,
        );
      }
      const { result } = prepared.outcome;
      const verifiedStop = result.lifecycle === "stopped" && result.evidence.some((ref) => ref.status === "verified");
      if (verifiedStop) {
        if (session.lifecycle === "stopped") {
          return { data: loadSessionDto(tx, session.sessionId), evidence: result.evidence };
        }
        const moved = applySessionTransition(tx, ctx, session, { to: "stopped", evidence: result.evidence });
        if (moved === undefined) {
          return sessionFailure(
            SESSION_ERROR_CODES.invalidTransition,
            `The runtime stopped, but the session is already ${session.lifecycle}`,
            session.sessionId,
          );
        }
        return { data: loadSessionDto(tx, session.sessionId) };
      }
      const code =
        result.lifecycle === "failed" ? SESSION_ERROR_CODES.stopFailed : SESSION_ERROR_CODES.stopUnknown;
      const at = ctx.now();
      insertHistory(tx.db, {
        sessionId: session.sessionId,
        from: session.lifecycle,
        to: session.lifecycle,
        reasonCode: code,
        evidence: result.evidence.length > 0 ? result.evidence : [{ ...ownerEvidence(at), status: "unknown" }],
        correlationId: ctx.correlationId,
        at,
      });
      return sessionFailure(
        code,
        code === SESSION_ERROR_CODES.stopFailed
          ? "The runtime reported that the session could not be stopped"
          : "The runtime did not confirm that the session stopped; it may still be running",
        session.sessionId,
        true,
      );
    },
  });

  const continueCommand = defineCommand({
    name: SESSION_CONTINUE,
    payloadSchema: continueSessionPayloadSchema,
    prepare: async (payload, { db }): Promise<SendPrepared> => {
      const session = findSession(db, payload.sessionId);
      if (session === undefined || session.lifecycle !== "waiting" || !supervisor.hasLive(session.sessionId)) {
        return { kind: "skipped" };
      }
      try {
        await supervisor.send(session.sessionId, payload.message);
        return { kind: "sent" };
      } catch {
        return { kind: "send_failed" };
      }
    },
    handler: (tx, payload, ctx, prepared): CommandOutcome<Session> => {
      const session = findSession(tx.db, payload.sessionId);
      if (session === undefined) return sessionNotFound(payload.sessionId);
      switch (session.lifecycle) {
        case "stopped":
        case "failed":
        case "cancelled":
        case "archived":
          return sessionFailure(
            SESSION_ERROR_CODES.resumeUnavailable,
            `A ${session.lifecycle} session cannot be continued; start a new session`,
            session.sessionId,
          );
        case "creating":
        case "running":
          return sessionFailure(
            SESSION_ERROR_CODES.invalidTransition,
            `The session is ${session.lifecycle}; a message can only be sent while it is waiting`,
            session.sessionId,
          );
        case "waiting":
          break;
      }
      if (prepared.kind === "skipped") {
        return sessionFailure(SESSION_ERROR_CODES.notLive, "The session has no live runtime", session.sessionId);
      }
      if (prepared.kind === "send_failed") {
        return sessionFailure(
          SESSION_ERROR_CODES.resumeUnavailable,
          "The runtime did not accept the message",
          session.sessionId,
          true,
        );
      }
      touchActivity(tx.db, session.sessionId, ctx.now());
      appendSessionEvent(tx, ctx, session.sessionId, SESSION_EVENT_TYPES.inputSent, {
        sessionId: session.sessionId,
        length: payload.message.length,
      });
      return { data: loadSessionDto(tx, session.sessionId) };
    },
  });

  const rename = defineCommand({
    name: SESSION_RENAME,
    payloadSchema: renameSessionPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<Session> => {
      const session = findSession(tx.db, payload.sessionId);
      if (session === undefined) return sessionNotFound(payload.sessionId);
      updateName(tx.db, session.sessionId, payload.name, ctx.now());
      appendSessionEvent(tx, ctx, session.sessionId, SESSION_EVENT_TYPES.renamed, {
        sessionId: session.sessionId,
        name: payload.name,
      });
      return { data: loadSessionDto(tx, session.sessionId) };
    },
  });

  const archive = defineCommand({
    name: SESSION_ARCHIVE,
    payloadSchema: archiveSessionPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<Session> => {
      const session = findSession(tx.db, payload.sessionId);
      if (session === undefined) return sessionNotFound(payload.sessionId);
      if (!isArchivableLifecycle(session.lifecycle)) {
        return sessionFailure(
          SESSION_ERROR_CODES.invalidTransition,
          `A ${session.lifecycle} session cannot be archived; only stopped, failed or cancelled sessions can`,
          session.sessionId,
        );
      }
      applySessionTransition(tx, ctx, session, { to: "archived", evidence: [ownerEvidence(ctx.now())] });
      appendSessionEvent(tx, ctx, session.sessionId, SESSION_EVENT_TYPES.archived, { sessionId: session.sessionId });
      return { data: loadSessionDto(tx, session.sessionId) };
    },
  });

  return [start, stop, continueCommand, rename, archive];
}
