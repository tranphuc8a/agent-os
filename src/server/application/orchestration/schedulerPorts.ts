import type { EvidenceRef } from "../../../shared/contracts/index.js";
import type { InstructionCapability } from "../../domain/orchestration/controls.js";
import type { ExternalFact, SessionObservation } from "../../domain/orchestration/scheduling.js";
import type { Tx } from "../unitOfWork.js";
import type { OrchestrationContext } from "./orchestrationSupport.js";

/** What the scheduler hands to MOD-05 to start the session of one attempt. Ids only: the agent is its run SNAPSHOT. */
export type SessionDispatchRequest = {
  runId: string;
  nodeId: string;
  taskId: string;
  projectId: string;
  agentId: string;
  agentSnapshotId: string;
};

/**
 * What MOD-05 answers. `refused` carries a stable code (MOD-09's or MOD-05's), never free text; `approval` means
 * MOD-09 wants the user's decision first (nothing was started, nothing was consumed).
 */
export type SessionDispatchOutcome =
  | { kind: "started"; sessionId: string; evidence: EvidenceRef[] }
  | { kind: "approval"; approvalId: string }
  | { kind: "refused"; code: string };

/**
 * The one way a run starts a session. Defined here, implemented by the sessions module at the container's wiring:
 * an internal function (no route, no command), run inside the dispatch transaction so the session, its audit and its
 * start are committed together with the attempt that names it.
 */
export type SessionDispatchPort = {
  startForRun(tx: Tx, ctx: OrchestrationContext, request: SessionDispatchRequest): SessionDispatchOutcome;
};

/** MOD-04's verdict on a task's required acceptance criteria, read from its stored criteria (never from messages). */
export type AcceptanceEvidencePort = {
  read(taskId: string): { verified: boolean; evidence: EvidenceRef[] };
};

/** MOD-04 prerequisites of a task that are not nodes of the run, evaluated now. */
export type PrerequisitePort = {
  externalsOf(taskId: string, insideTaskIds: ReadonlySet<string>): ExternalFact[];
};

/** MOD-05's stored lifecycle of a session; `undefined` for a session that does not exist. */
export type SessionObservationPort = {
  observe(sessionId: string): SessionObservation | undefined;
};

/** MOD-09's state of an approval a node waits for. */
export type ApprovalStatePort = {
  stateOf(approvalId: string): "pending" | "approved" | "closed" | undefined;
};

/**
 * What stopping the session of an attempt came to. `stopped`: the runtime confirmed the stop with verified evidence and
 * MOD-05 recorded the session as stopped (reason `run_stop`). `ended`: the session had already ended, MOD-05 has the
 * evidence. `unconfirmed`: nothing proves the session stopped (the runtime failed, did not answer, or no live process
 * is known): the run must not be reported as stopped. `waiting`: the session's start has not concluded (it is still
 * `creating`), so there is nothing to stop yet and nothing is claimed either way; it is asked again when it moves.
 */
export type SessionStopResult = { kind: "stopped" | "ended" | "waiting" } | { kind: "unconfirmed"; code: string };

/**
 * The one way a run stops a session. Defined here, implemented by the sessions module over the same supervisor stop
 * and the same lifecycle transition as `session.stop`: an async internal function (no route, no command) that
 * changes nothing in this module's tables; the scheduler follows the session's own evidence afterwards.
 */
export type SessionStopPort = {
  stop(sessionId: string, correlationId: string): Promise<SessionStopResult>;
};

/** What delivering an additional instruction came to; `sent` means the runtime accepted it, never that the agent read it. */
export type InstructionDelivery =
  | { kind: "sent"; evidence: EvidenceRef[] }
  | { kind: "failed"; code: string; evidence: EvidenceRef[] }
  | { kind: "unknown" }
  | { kind: "not_accepting"; code: string };

/**
 * The way an instruction reaches the live session of a node (WO-014): implemented by the sessions module over the same
 * send path as `session.continue`. `capability` is the runtime's verified ability to take input; anything but
 * `verified` means nothing is sent.
 */
export type SessionInstructionPort = {
  capability(sessionId: string): InstructionCapability;
  deliver(sessionId: string, message: string): Promise<InstructionDelivery>;
};

export type SchedulerPorts = {
  dispatch: SessionDispatchPort;
  acceptance: AcceptanceEvidencePort;
  prerequisites: PrerequisitePort;
  observation: SessionObservationPort;
  approvals: ApprovalStatePort;
  sessionStop: SessionStopPort;
};
