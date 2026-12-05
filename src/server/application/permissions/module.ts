import { randomUUID } from "node:crypto";
import type { ProjectModuleDeps } from "../projects/ports.js";
import type { ApprovalGate } from "../projects/ports.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import { createApprovalGate } from "./approvalGate.js";
import { createAuthorizationService, type AuthorizationService } from "./authorization.js";
import { unconfirmedRunPolicy, type RunPolicyPort } from "./ports.js";

/** Tunables the container accepts; tests inject a clock and a run-policy port. There is no switch that weakens a check. */
export type ApprovalModuleOptions = {
  clock?: () => number;
  runPolicy?: RunPolicyPort;
};

export type ApprovalModule = {
  /** The MOD-03 port: read-only peek at the persisted approvals. This is what the project/session guards use. */
  gate: ApprovalGate;
  /** request / enforce / expireOverdue; the approval commands are built from it. */
  service: AuthorizationService;
  clock: () => number;
  /** Pending requests that were overdue at startup and are now recorded as `expired`. */
  expiredAtStartup: number;
};

/**
 * Builds MOD-09: the gate for MOD-03, the authorization service and the startup recovery (only ever
 * moves overdue pending requests to `expired`; it never approves, denies or widens a scope).
 */
export function createApprovalModule(
  uow: UnitOfWorkDeps,
  projectDeps: ProjectModuleDeps,
  options: ApprovalModuleOptions = {},
): ApprovalModule {
  const clock = options.clock ?? Date.now;
  const gate = createApprovalGate(uow.db, clock);
  const service = createAuthorizationService({
    projectDeps,
    gate,
    runPolicy: options.runPolicy ?? unconfirmedRunPolicy,
  });
  const expiredAtStartup = withTransaction(uow, (tx) =>
    service.expireOverdue(tx, { now: () => new Date(clock()).toISOString(), correlationId: randomUUID() }),
  );
  return { gate, service, clock, expiredAtStartup };
}
