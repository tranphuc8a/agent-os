import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  APPROVALS_PATH,
  approvalIdFromParams,
  AUDIT_PATH,
  auditListQuerySchema,
  listApprovalsQuerySchema,
  ok,
  type ApiResult,
  type ApprovalDetail,
  type ApprovalList,
  type AuditList,
} from "../../shared/contracts/index.js";
import { getApprovalDetail, hasOverdue, listApprovalViews, listAuditViews } from "../application/permissions/approvalQueries.js";
import type { ApprovalModule } from "../application/permissions/module.js";
import { withTransaction, type UnitOfWorkDeps } from "../application/unitOfWork.js";
import { sendEnvelope, sendError } from "./errors.js";

export type ApprovalRouteOptions = { uow: UnitOfWorkDeps; approvals: Pick<ApprovalModule, "service" | "clock"> };

const MAX_ISSUES_SHOWN = 10;

/** Field paths and zod codes only: never the received values (they are user input). */
function summarize(issues: readonly z.core.$ZodIssue[]): string {
  const shown = issues
    .slice(0, MAX_ISSUES_SHOWN)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"} (${issue.code})`);
  return `Validation failed: ${shown.join(", ")}`;
}

const invalid = (request: FastifyRequest, reply: FastifyReply, issues: readonly z.core.$ZodIssue[]) =>
  sendError(request, reply, 400, "VALIDATION_FAILED", summarize(issues));

/**
 * Reads of MOD-09 (session required: the global session hook covers /api/*). Fixed, named queries over
 * stored state: nothing here accepts a path or a command. Deciding is only the named commands
 * approval.approve / approval.deny / approval.cancel on POST /api/commands/:operation (session + CSRF).
 * Before answering, requests whose expiry time passed are recorded as `expired`, so a read never shows
 * an overdue request as pending.
 */
export function registerApprovalRoutes(app: FastifyInstance, { uow, approvals }: ApprovalRouteOptions): void {
  const settleExpiry = (): void => {
    const now = (): string => new Date(approvals.clock()).toISOString();
    if (!hasOverdue(uow.db, now())) return;
    withTransaction(uow, (tx) => approvals.service.expireOverdue(tx, { now, correlationId: randomUUID() }));
  };

  app.get(APPROVALS_PATH, (request, reply): ApiResult<ApprovalList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = listApprovalsQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    settleExpiry();
    return ok(listApprovalViews(uow.db, query.data), []);
  });

  /** The append-only audit trail (FR-046): fixed filters (project, category) and a stable seq cursor. */
  app.get(AUDIT_PATH, (request, reply): ApiResult<AuditList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = auditListQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return ok(listAuditViews(uow.db, query.data), []);
  });

  app.get<{ Params: { approvalId: string } }>(
    `${APPROVALS_PATH}/:approvalId`,
    (request, reply): ApiResult<ApprovalDetail> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = approvalIdFromParams.safeParse(request.params.approvalId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      settleExpiry();
      const outcome = getApprovalDetail(uow.db, id.data);
      if (outcome.ok === false) return sendEnvelope(reply, { ...outcome.error, correlationId: request.id });
      return ok(outcome.data, outcome.data.approval.evidence);
    },
  );
}
