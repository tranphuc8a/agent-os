import {
  COLLABORATION_LIST_DEFAULT_LIMIT,
  type HandoffDetail,
  type ListMessagesQuery,
  type MessageDetail,
  type MessageList,
} from "../../../shared/contracts/index.js";
import {
  findSupersedingHandoffId,
  listHandoffIdsByMessage,
  listMessages,
  listTransportEventsOf,
} from "../../infrastructure/sqlite/collaborationRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import type { CollaborationOutcome } from "./collaborationSupport.js";
import { loadHandoffDetailById, loadMessageDetail, toMessageRecord } from "./collaborationViews.js";

/**
 * Filtered by task/run/session/correlation (and sender, recipient, kind). Ordered by seq (the commit order); the cursor is
 * the seq of the last message returned, so a page boundary never shifts when new messages arrive.
 */
export function listMessageViews(db: Db, query: ListMessagesQuery): MessageList {
  const limit = query.limit ?? COLLABORATION_LIST_DEFAULT_LIMIT;
  const rows = listMessages(db, {
    limit: limit + 1,
    order: query.order ?? "desc",
    ...(query.taskId === undefined ? {} : { taskId: query.taskId }),
    ...(query.runId === undefined ? {} : { runId: query.runId }),
    ...(query.sessionId === undefined ? {} : { sessionId: query.sessionId }),
    ...(query.correlationId === undefined ? {} : { correlationId: query.correlationId }),
    ...(query.relatedMessageId === undefined ? {} : { relatedMessageId: query.relatedMessageId }),
    ...(query.senderId === undefined ? {} : { senderId: query.senderId }),
    ...(query.recipientId === undefined ? {} : { recipientId: query.recipientId }),
    ...(query.kind === undefined ? {} : { kind: query.kind }),
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
  });
  const page = rows.slice(0, limit);
  const ids = page.map((row) => row.messageId);
  const events = listTransportEventsOf(db, ids);
  const handoffs = listHandoffIdsByMessage(db, ids);
  const last = page[page.length - 1];
  return {
    messages: page.map((row) => {
      const handoffId = handoffs.get(row.messageId);
      const supersededBy = handoffId === undefined ? undefined : findSupersedingHandoffId(db, handoffId);
      return toMessageRecord(row, events.get(row.messageId) ?? [], handoffId, supersededBy);
    }),
    ...(rows.length > limit && last !== undefined ? { nextCursor: String(last.seq) } : {}),
  };
}

export const getMessageDetail = (db: Db, messageId: string): CollaborationOutcome<MessageDetail> =>
  loadMessageDetail(db, messageId);

export const getHandoffDetail = (db: Db, handoffId: string): CollaborationOutcome<HandoffDetail> =>
  loadHandoffDetailById(db, handoffId);
