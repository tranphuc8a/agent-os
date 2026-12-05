import {
  TASK_ERROR_CODES,
  TASK_LIST_DEFAULT_LIMIT,
  type ListTasksQuery,
  type TaskDetail,
  type TaskList,
} from "../../../shared/contracts/index.js";
import { searchTerms } from "../../domain/projects/search.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { findTask } from "../../infrastructure/sqlite/taskRepository.js";
import { taskFailure, type TaskOutcome } from "./taskSupport.js";
import { buildTaskDetail, buildTaskList } from "./taskViews.js";

const PROJECT_NOT_FOUND = "PROJECT_NOT_FOUND";

/** Tasks of ONE existing project (archived projects stay readable). */
export function listProjectTasks(db: Db, query: ListTasksQuery): TaskOutcome<TaskList> {
  if (getProject(db, query.projectId) === undefined) {
    return taskFailure(PROJECT_NOT_FOUND, "Project not found", query.projectId);
  }
  return {
    ok: true,
    data: buildTaskList(db, {
      projectId: query.projectId,
      terms: query.q === undefined ? [] : searchTerms(query.q),
      limit: query.limit ?? TASK_LIST_DEFAULT_LIMIT,
      ...(query.lifecycle === undefined ? {} : { lifecycle: query.lifecycle }),
    }),
  };
}

/** A task is visible only through the project it belongs to; any other project id reads as not found. */
export function getProjectTask(db: Db, projectId: string, taskId: string): TaskOutcome<TaskDetail> {
  const task = findTask(db, taskId);
  const detail = task !== undefined && task.projectId === projectId ? buildTaskDetail(db, taskId) : undefined;
  return detail === undefined
    ? taskFailure(TASK_ERROR_CODES.notFound, "Task not found", taskId)
    : { ok: true, data: detail };
}
