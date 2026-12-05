import { createHash } from "node:crypto";
import type { WorkspaceAction } from "../../../shared/contracts/index.js";

/** The exact binding of an approval (design MOD-09 §4): agent, action, canonical target, scope, grant, run. */
export type ApprovalBinding = {
  projectId: string;
  action: WorkspaceAction;
  /** Canonical target (verified filesystem evidence), never the requested spelling. */
  target: string;
  /** Canonical workspace root. */
  scope: string;
  /** The live workspace grant the approval was requested under (a re-issued grant is a different grant). */
  grantId: string;
  agentId?: string | undefined;
  runId?: string | undefined;
  sessionId?: string | undefined;
};

const BINDING_VERSION = "agent-os/approval-binding/v2";

/**
 * sha256 (hex) over a fixed-order tuple. JSON encoding keeps field boundaries unambiguous (a path
 * containing a separator cannot shift into a neighbouring field) and `null` marks an absent id, so
 * "no run" never equals any run.
 */
export function bindingHashOf(binding: ApprovalBinding): string {
  const tuple = [
    BINDING_VERSION,
    binding.projectId,
    binding.agentId ?? null,
    binding.action,
    binding.target,
    binding.scope,
    binding.grantId,
    binding.runId ?? null,
    binding.sessionId ?? null,
  ];
  return createHash("sha256").update(JSON.stringify(tuple), "utf8").digest("hex");
}
