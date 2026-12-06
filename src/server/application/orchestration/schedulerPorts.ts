import type { EvidenceRef } from "../../../shared/contracts/index.js";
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

export type SchedulerPorts = {
  dispatch: SessionDispatchPort;
  acceptance: AcceptanceEvidencePort;
  prerequisites: PrerequisitePort;
  observation: SessionObservationPort;
  approvals: ApprovalStatePort;
};
