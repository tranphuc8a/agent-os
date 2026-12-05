import {
  ORCHESTRATION_LIST_DEFAULT_LIMIT,
  type ListRunsQuery,
  type ListWorkflowsQuery,
  type RunList,
  type WorkflowList,
} from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { listRuns, listWorkflows } from "../../infrastructure/sqlite/orchestrationRepository.js";
import { toRun, toWorkflow } from "./orchestrationViews.js";

/** Reads one row more than asked: that row only proves a next page exists, it is never returned. */
function page<T extends { seq: number }>(rows: readonly T[], limit: number): { items: T[]; nextCursor?: string } {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return rows.length > limit && last !== undefined ? { items, nextCursor: String(last.seq) } : { items };
}

export function listWorkflowViews(db: Db, query: ListWorkflowsQuery): WorkflowList {
  const limit = query.limit ?? ORCHESTRATION_LIST_DEFAULT_LIMIT;
  const rows = listWorkflows(db, {
    ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    ...(query.lifecycle === undefined ? {} : { lifecycle: query.lifecycle }),
    ...(query.cursor === undefined ? {} : { cursor: Number(query.cursor) }),
    limit: limit + 1,
  });
  const { items, nextCursor } = page(rows, limit);
  return { workflows: items.map(toWorkflow), ...(nextCursor === undefined ? {} : { nextCursor }) };
}

export function listRunViews(db: Db, query: ListRunsQuery): RunList {
  const limit = query.limit ?? ORCHESTRATION_LIST_DEFAULT_LIMIT;
  const rows = listRuns(db, {
    ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    ...(query.workflowId === undefined ? {} : { workflowId: query.workflowId }),
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.cursor === undefined ? {} : { cursor: Number(query.cursor) }),
    limit: limit + 1,
  });
  const { items, nextCursor } = page(rows, limit);
  return { runs: items.map(toRun), ...(nextCursor === undefined ? {} : { nextCursor }) };
}
