import {
  PROJECT_EVENT_SOURCE,
  PROJECT_EVENT_TYPES,
  type WorkspaceGrant,
  type WorkspaceGrantLifecycle,
} from "../../../shared/contracts/index.js";
import type { Tx } from "../unitOfWork.js";

export type GrantChangeKind = "created" | "promoted" | "revoked";
export type GrantChangeTrigger = "create" | "update" | "validate" | "archive";

type GrantState = { lifecycle: WorkspaceGrantLifecycle; root: string };

/**
 * Audit record of one grant transition, appended in the transaction that makes it. The canonical
 * roots are deliberate evidence of what scope was granted, replaced or revoked; nothing else
 * sensitive (no project name or metadata) is included.
 */
export function appendGrantChanged(
  tx: Tx,
  context: { now: string; correlationId: string },
  change: {
    projectId: string;
    grantId: string;
    kind: GrantChangeKind;
    trigger: GrantChangeTrigger;
    from: GrantState | null;
    to: GrantState | null;
  },
): void {
  tx.appendEvent({
    entityType: "project",
    entityId: change.projectId,
    eventType: PROJECT_EVENT_TYPES.grantChanged,
    occurredAt: context.now,
    source: PROJECT_EVENT_SOURCE,
    correlationId: context.correlationId,
    payload: {
      grantId: change.grantId,
      change: change.kind,
      trigger: change.trigger,
      previousLifecycle: change.from?.lifecycle ?? null,
      newLifecycle: change.to?.lifecycle ?? null,
      previousRoot: change.from?.root ?? null,
      newRoot: change.to?.root ?? null,
    },
  });
}

export const stateOf = (grant: WorkspaceGrant): GrantState => ({
  lifecycle: grant.lifecycle,
  root: grant.canonicalWorkspaceRoot,
});
