import {
  AGENT_ERROR_CODES,
  AGENT_NAME_MAX_LENGTH,
  type AgentChanges,
  type AgentConfig,
  type AgentLifecycle,
  type AgentSnapshot,
} from "../../../shared/contracts/index.js";
import type { EvidenceRef } from "../../../shared/contracts/index.js";

export type AgentRuleFailure = { code: string; message: string };

export type AgentLifecycleAction = "enable" | "disable" | "delete";

export const COPY_SUFFIX = "(bản sao";
const MAX_COPY_ATTEMPTS = 1000;

/** Case-insensitive comparison key of an agent name (NFC, lower-cased). */
export function nameKeyOf(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Strictly later than `previous`, so optimistic updatedAt checks stay unambiguous within one millisecond. */
export function nextTimestamp(previous: string, now: string): string {
  const previousMs = Date.parse(previous);
  const nowMs = Date.parse(now);
  return nowMs > previousMs ? now : new Date(previousMs + 1).toISOString();
}

/** An agent that can run needs a role and instructions (mod-02 §6, design §5.2). */
export function checkRunnableContent(
  config: Pick<AgentConfig, "roleDescription" | "instructions">,
): AgentRuleFailure | undefined {
  if (config.roleDescription.trim() === "") {
    return { code: AGENT_ERROR_CODES.roleRequired, message: "An active agent needs a role description" };
  }
  if (config.instructions.trim() === "") {
    return { code: AGENT_ERROR_CODES.instructionsRequired, message: "An active agent needs instructions" };
  }
  return undefined;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const EDITABLE_FIELDS = [
  "name",
  "roleDescription",
  "instructions",
  "runtimeId",
  "model",
  "defaultProjectId",
  "limits",
] as const;

export type EditableField = (typeof EDITABLE_FIELDS)[number];

/** `null` in `changes` clears an optional field. Returns the edited copy and which fields really changed. */
export function applyChanges(
  current: AgentConfig,
  changes: AgentChanges,
  updatedAt: string,
): { config: AgentConfig; changedFields: EditableField[] } {
  const next: AgentConfig = { ...current, updatedAt };
  const changedFields: EditableField[] = [];
  for (const field of EDITABLE_FIELDS) {
    const change = changes[field];
    if (change === undefined) continue;
    const before: unknown = current[field];
    const after: unknown = change === null ? undefined : change;
    if (!sameValue(before, after)) changedFields.push(field);
    if (change === null) {
      delete next[field as "model" | "defaultProjectId" | "limits"];
    } else {
      Object.assign(next, { [field]: change });
    }
  }
  return { config: next, changedFields };
}

/** Allowed lifecycle moves: draft|disabled -> active, active -> disabled, draft|active|disabled -> deleted. */
export function transitionOf(
  current: AgentLifecycle,
  action: AgentLifecycleAction,
): { to: AgentLifecycle } | AgentRuleFailure {
  if (current === "deleted") {
    return { code: AGENT_ERROR_CODES.deleted, message: "The agent was deleted" };
  }
  const allowed =
    (action === "enable" && (current === "draft" || current === "disabled")) ||
    (action === "disable" && current === "active") ||
    action === "delete";
  if (!allowed) {
    return {
      code: AGENT_ERROR_CODES.invalidTransition,
      message: `Cannot ${action} an agent that is ${current}`,
    };
  }
  return { to: action === "enable" ? "active" : action === "disable" ? "disabled" : "deleted" };
}

/** "<name> (bản sao)", then "(bản sao 2)", ... until `isTaken` is false; the name stays within the length limit. */
export function copyNameFor(sourceName: string, isTaken: (candidate: string) => boolean): string | undefined {
  for (let attempt = 1; attempt <= MAX_COPY_ATTEMPTS; attempt += 1) {
    const suffix = ` ${COPY_SUFFIX}${attempt === 1 ? "" : ` ${attempt}`})`;
    const base = sourceName.slice(0, AGENT_NAME_MAX_LENGTH - suffix.length).trimEnd();
    const candidate = `${base}${suffix}`;
    if (!isTaken(candidate)) return candidate;
  }
  return undefined;
}

export function snapshotOf(
  config: AgentConfig,
  snapshotId: string,
  createdAt: string,
  runtimeEvidence: EvidenceRef[],
): AgentSnapshot {
  const snapshot: AgentSnapshot = {
    snapshotId,
    agentId: config.agentId,
    createdAt,
    lifecycle: "immutable",
    name: config.name,
    roleDescription: config.roleDescription,
    instructions: config.instructions,
    runtimeId: config.runtimeId,
    runtimeEvidence: structuredClone(runtimeEvidence),
  };
  if (config.model !== undefined) snapshot.model = config.model;
  if (config.defaultProjectId !== undefined) snapshot.defaultProjectId = config.defaultProjectId;
  if (config.limits !== undefined) snapshot.limits = structuredClone(config.limits);
  return snapshot;
}
