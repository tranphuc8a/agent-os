import { z } from "zod";

/** What the log may say about a scheduler failure: kinds and ids only, never a message, a stack, a path or content. */
export type SchedulerErrorReport = { errorName: string; errorCode?: string; runId?: string };

const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const runIdSchema = z.uuid();

/**
 * Reduces an error thrown inside a scheduler step to the few fields that are safe to log. An error message of a
 * database or a filesystem can carry a path or a value of the user's, so the message is never part of it.
 */
export function describeSchedulerError(error: unknown, context?: { runId?: string }): SchedulerErrorReport {
  const name = error instanceof Error && SAFE_NAME.test(error.name) ? error.name : "Error";
  const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : undefined;
  const runId = context?.runId !== undefined && runIdSchema.safeParse(context.runId).success ? context.runId : undefined;
  return {
    errorName: name,
    ...(code !== undefined && SAFE_CODE.test(code) ? { errorCode: code } : {}),
    ...(runId === undefined ? {} : { runId }),
  };
}
