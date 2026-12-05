import { randomUUID } from "node:crypto";
import {
  PROJECT_EVENT_SOURCE,
  PROJECT_EVENT_TYPES,
  type WorkspaceGrant,
  type WorkspaceGrantLifecycle,
} from "../../../shared/contracts/index.js";
import { insertAudit } from "../../infrastructure/sqlite/approvalRepository.js";
import type { Tx } from "../unitOfWork.js";

export type GrantChangeKind = "created" | "promoted" | "revoked";
export type GrantChangeTrigger = "create" | "update" | "validate" | "archive";

type GrantState = { lifecycle: WorkspaceGrantLifecycle; root: string };

const AUDIT_KIND = {
  created: "grant_created",
  promoted: "grant_promoted",
  revoked: "grant_revoked",
} as const;

/**
 * Event AND audit record (`permission_change`, FR-046) of one grant transition, appended in the transaction
 * that makes it: if either cannot be stored the grant change itself is rolled back. The canonical
 * roots are deliberate evidence of what scope was granted, replaced or revoked; nothing else
 * sensitive (no project name or metadata) is included. The audit row goes straight to MOD-09's append-only
 * store (infrastructure), so MOD-03 does not depend on MOD-09's application layer.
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
  const event = tx.appendEvent({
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
  insertAudit(tx.db, {
    auditId: randomUUID(),
    // Every grant change comes from a user command (create/update/archive/validate), never from the system.
    actor: "user",
    category: "permission_change",
    kind: AUDIT_KIND[change.kind],
    projectId: change.projectId,
    grantId: change.grantId,
    scope: change.to?.root ?? change.from?.root,
    reasonCode: change.trigger,
    detail: {
      previousLifecycle: change.from?.lifecycle ?? null,
      newLifecycle: change.to?.lifecycle ?? null,
      previousRoot: change.from?.root ?? null,
      newRoot: change.to?.root ?? null,
    },
    evidence: [{ source: PROJECT_EVENT_SOURCE, occurredAt: context.now, eventId: event.eventId, status: "verified" }],
    correlationId: context.correlationId,
    occurredAt: context.now,
  });
}

export const stateOf = (grant: WorkspaceGrant): GrantState => ({
  lifecycle: grant.lifecycle,
  root: grant.canonicalWorkspaceRoot,
});
