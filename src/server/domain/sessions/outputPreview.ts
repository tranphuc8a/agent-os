import {
  SESSION_EVENT_PREVIEW_MAX_BYTES,
  SESSION_EVENT_PREVIEW_MAX_LINES,
  type SessionOutputAppendedPayload,
  type SessionOutputLine,
} from "../../../shared/contracts/index.js";
import { byteLength, cutToBytes } from "./outputBudget.js";

/**
 * Payload of SessionOutputAppended for a contiguous run of stored lines (at least one): the sequence range
 * plus the leading lines that fit the preview limits (the first line is cut to the byte limit when it alone exceeds it). The remainder is read
 * through GET /api/sessions/:id/output?after=.
 */
export function buildOutputPreview(
  sessionId: string,
  lines: readonly SessionOutputLine[],
  maxLines: number = SESSION_EVENT_PREVIEW_MAX_LINES,
  maxBytes: number = SESSION_EVENT_PREVIEW_MAX_BYTES,
): SessionOutputAppendedPayload {
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (first === undefined || last === undefined) throw new Error("buildOutputPreview needs at least one line");
  const shown: SessionOutputLine[] = [];
  let bytes = 0;
  for (const line of lines) {
    const size = byteLength(line.text);
    if (shown.length >= maxLines) break;
    if (bytes + size > maxBytes) {
      if (shown.length === 0) shown.push({ ...line, text: cutToBytes(line.text, maxBytes), truncated: true });
      break;
    }
    shown.push(line);
    bytes += size;
  }
  return {
    sessionId,
    fromSequence: first.sequence,
    toSequence: last.sequence,
    lineCount: lines.length,
    lines: shown,
    linesOmitted: shown.length < lines.length,
  };
}
