import {
  RUNTIME_ERROR_CODES,
  type CapabilityReport,
  type RuntimeDescriptor,
} from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findRuntime, latestCapabilities, listRuntimes } from "../../infrastructure/sqlite/runtimeRepository.js";
import { NO_CAPABILITY_EVIDENCE_SOURCE } from "../agents/runtimeCapabilityReader.js";
import { runtimeFailure, toDescriptor } from "./runtimeSupport.js";
import type { CommandFailure } from "../commands.js";

export type RuntimeQueryOutcome<D> = { ok: true; data: D } | CommandFailure;

const notFound = (runtimeId: string) => runtimeFailure(RUNTIME_ERROR_CODES.notFound, "Runtime not found", runtimeId);

export function listRuntimeDescriptors(db: Db): RuntimeDescriptor[] {
  return listRuntimes(db).map(toDescriptor);
}

export function getRuntimeDescriptor(db: Db, runtimeId: string): RuntimeQueryOutcome<RuntimeDescriptor> {
  const runtime = findRuntime(db, runtimeId);
  return runtime === undefined ? notFound(runtimeId) : { ok: true, data: toDescriptor(runtime) };
}

/** runtime.capabilities: newest evidence per capability; a capability without evidence is `unknown`. */
export function getCapabilityReport(
  db: Db,
  runtimeId: string,
  clock: () => number = Date.now,
): RuntimeQueryOutcome<CapabilityReport> {
  const runtime = findRuntime(db, runtimeId);
  if (runtime === undefined) return notFound(runtimeId);
  const latest = latestCapabilities(db, runtimeId);
  const checkedAt = latest.observedAt ?? runtime.checkedAt;
  return {
    ok: true,
    data: {
      runtimeId,
      checkedAt,
      capabilities: latest.states,
      evidence:
        latest.evidence.length > 0
          ? latest.evidence
          : [{ source: NO_CAPABILITY_EVIDENCE_SOURCE, occurredAt: new Date(clock()).toISOString(), status: "unknown" }],
    },
  };
}
