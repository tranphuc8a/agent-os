import type { Db } from "../../infrastructure/sqlite/database.js";
import { findApproval } from "../../infrastructure/sqlite/approvalRepository.js";

/**
 * The part of an approval a run may read: waiting for the user, decided yes and not used yet, or over (denied,
 * expired, withdrawn or already consumed). A denial stays a denial: nothing here ever turns it back.
 */
export function createApprovalState(db: Db): { stateOf(approvalId: string): "pending" | "approved" | "closed" | undefined } {
  return {
    stateOf: (approvalId) => {
      const approval = findApproval(db, approvalId);
      if (approval === undefined) return undefined;
      if (approval.lifecycle === "pending") return "pending";
      return approval.lifecycle === "approved" && approval.consumedAt === null ? "approved" : "closed";
    },
  };
}
