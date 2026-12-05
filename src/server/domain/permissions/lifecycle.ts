import type { ApprovalLifecycle } from "../../../shared/contracts/index.js";

/** ISO-8601 UTC strings of one fixed format compare correctly as text; the database relies on it too. */
export const isAtOrAfter = (now: string, instant: string): boolean => now >= instant;

/** A pending request is overdue (and must become `expired`) from `expiresAt` on. */
export function isOverdue(lifecycle: ApprovalLifecycle, expiresAt: string, now: string): boolean {
  return lifecycle === "pending" && isAtOrAfter(now, expiresAt);
}

export type ApprovalUseState = {
  lifecycle: ApprovalLifecycle;
  usableUntil: string | null;
  consumedAt: string | null;
};

/**
 * An approval authorizes an action only while it is approved, not yet consumed and inside its usable
 * window. Expiry, denial, cancellation, consumption and a stale window all mean "not authorized".
 */
export function isUsable(approval: ApprovalUseState, now: string): boolean {
  return (
    approval.lifecycle === "approved" &&
    approval.consumedAt === null &&
    approval.usableUntil !== null &&
    now < approval.usableUntil
  );
}

export const isTerminalApproval = (lifecycle: ApprovalLifecycle): boolean => lifecycle !== "pending";

export function addMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}
