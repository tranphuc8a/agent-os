import {
  SESSION_LIST_DEFAULT_LIMIT,
  SESSION_OUTPUT_PAGE_DEFAULT_LIMIT,
  SESSION_OUTPUT_PAGE_MAX_BYTES,
  type ListSessionsQuery,
  type Session,
  type SessionList,
  type SessionOutputPage,
  type SessionOutputQuery,
} from "../../../shared/contracts/index.js";
import { byteLength } from "../../domain/sessions/outputBudget.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  findSession,
  latestEvidence,
  listSessions,
  readOutputAfter,
} from "../../infrastructure/sqlite/sessionRepository.js";
import { sessionNotFound, toSessionDto, type SessionOutcome } from "./sessionSupport.js";

/** Newest first. `nextCursor` is the seq of the last returned session; pass it back as `cursor`. */
export function listSessionViews(db: Db, query: ListSessionsQuery): SessionList {
  const limit = query.limit ?? SESSION_LIST_DEFAULT_LIMIT;
  const rows = listSessions(db, {
    limit: limit + 1,
    ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    ...(query.taskId === undefined ? {} : { taskId: query.taskId }),
    ...(query.lifecycle === undefined ? {} : { lifecycle: query.lifecycle }),
    ...(query.cursor === undefined ? {} : { beforeSeq: query.cursor }),
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    sessions: page.map((row) => toSessionDto(row, latestEvidence(db, row.sessionId))),
    ...(rows.length > limit && last !== undefined ? { nextCursor: String(last.seq) } : {}),
  };
}

export function getSessionView(db: Db, sessionId: string): SessionOutcome<Session> {
  const stored = findSession(db, sessionId);
  return stored === undefined
    ? sessionNotFound(sessionId)
    : { ok: true, data: toSessionDto(stored, latestEvidence(db, sessionId)) };
}

/**
 * Output lines after the `after` sequence, at most `limit` lines and SESSION_OUTPUT_PAGE_MAX_BYTES of text
 * (the first line is always returned). `nextCursor` (= last returned sequence) is present only when more follow.
 */
export function readSessionOutput(db: Db, sessionId: string, query: SessionOutputQuery): SessionOutcome<SessionOutputPage> {
  if (findSession(db, sessionId) === undefined) return sessionNotFound(sessionId);
  const limit = query.limit ?? SESSION_OUTPUT_PAGE_DEFAULT_LIMIT;
  const rows = readOutputAfter(db, sessionId, query.after ?? 0, limit + 1);
  const lines: SessionOutputPage["lines"] = [];
  let bytes = 0;
  for (const row of rows.slice(0, limit)) {
    const size = byteLength(row.text);
    if (lines.length > 0 && bytes + size > SESSION_OUTPUT_PAGE_MAX_BYTES) break;
    lines.push(row);
    bytes += size;
  }
  const last = lines[lines.length - 1];
  const more = rows.length > lines.length;
  return { ok: true, data: { lines, ...(more && last !== undefined ? { nextCursor: String(last.sequence) } : {}) } };
}
