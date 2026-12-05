import {
  AGENT_ERROR_CODES,
  type AgentCompatibilityRequest,
  type AgentCompatibilityResult,
  type AgentConfig,
  type AgentSnapshot,
} from "../../../shared/contracts/index.js";
import { evaluateCompatibility } from "../../domain/agents/compatibility.js";
import {
  findAgent,
  listAgents,
  listSnapshots,
  type AgentFilter,
} from "../../infrastructure/sqlite/agentRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { agentFailure, type AgentOutcome } from "./agentSupport.js";
import { NO_CAPABILITY_EVIDENCE_SOURCE, type RuntimeCapabilityReader } from "./runtimeCapabilityReader.js";
import type { RuntimeCapabilityReport } from "../../domain/agents/compatibility.js";

export function listAgentConfigs(db: Db, filter: AgentFilter): AgentConfig[] {
  return listAgents(db, filter);
}

export function getAgentConfig(db: Db, agentId: string): AgentOutcome<AgentConfig> {
  const agent = findAgent(db, agentId);
  return agent === undefined
    ? agentFailure(AGENT_ERROR_CODES.notFound, "Agent not found", agentId)
    : { ok: true, data: agent };
}

/** Snapshots stay readable for disabled and deleted agents. */
export function listAgentSnapshotsOf(db: Db, agentId: string): AgentOutcome<AgentSnapshot[]> {
  if (findAgent(db, agentId) === undefined) {
    return agentFailure(AGENT_ERROR_CODES.notFound, "Agent not found", agentId);
  }
  return { ok: true, data: listSnapshots(db, agentId) };
}

/**
 * Compatibility of an agent with a runtime. Unknown capability evidence (or a reader that fails)
 * yields `unknown`, never `compatible`.
 */
export function checkAgentCompatibility(
  db: Db,
  reader: RuntimeCapabilityReader,
  request: AgentCompatibilityRequest,
  clock: () => number = Date.now,
): AgentOutcome<AgentCompatibilityResult> {
  if (findAgent(db, request.agentId) === undefined) {
    return agentFailure(AGENT_ERROR_CODES.notFound, "Agent not found", request.agentId);
  }
  const occurredAt = new Date(clock()).toISOString();
  let report: RuntimeCapabilityReport;
  let readFailed = false;
  try {
    report = reader.read(request.runtimeId);
  } catch {
    readFailed = true;
    report = { capabilities: {}, evidence: [] };
  }
  const verdict = evaluateCompatibility(request.runtimeId, request.requiredCapabilities, report);
  const evidence = [...report.evidence];
  if (evidence.length === 0) {
    evidence.push({ source: NO_CAPABILITY_EVIDENCE_SOURCE, occurredAt, status: "unknown" });
  }
  return {
    ok: true,
    data: {
      ...verdict,
      reason: readFailed ? "Runtime capability evidence could not be read. Compatibility is not assumed." : verdict.reason,
      evidence,
    },
  };
}
