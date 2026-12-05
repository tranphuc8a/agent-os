import type { SessionOutputLine } from "../../../shared/contracts/index.js";

const CONTROL_PICTURES_BASE = 0x2400;
const DEL = 0x7f;

/** Characters that act on a terminal or can disguise text: C0 (except tab/newline), DEL, C1, bidi controls, BOM. */
function isUnsafe(code: number): boolean {
  if (code <= 0x1f) return code !== 0x09 && code !== 0x0a;
  if (code >= DEL && code <= 0x9f) return true;
  return code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || code === 0xfeff;
}

function visible(code: number): string {
  if (code <= 0x1f) return String.fromCodePoint(CONTROL_PICTURES_BASE + code);
  if (code === DEL) return "\u2421";
  return `\\u{${code.toString(16).toUpperCase()}}`;
}

/**
 * Terminal output is shown as plain text only: React escapes markup, and this makes control characters
 * (including ESC of ANSI colour/cursor sequences) visible instead of letting them act on anything.
 */
export function sanitizeTerminalText(text: string): string {
  let out = "";
  let from = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (!isUnsafe(code)) continue;
    out += text.slice(from, index) + visible(code);
    from = index + 1;
  }
  return from === 0 ? text : out + text.slice(from);
}

export type OutputTypeView = { label: string; description: string };

/** Text labels of the four output kinds (never conveyed by colour alone). */
export const OUTPUT_TYPE_VIEWS: Readonly<Record<SessionOutputLine["outputType"], OutputTypeView>> = {
  stdout: { label: "stdout", description: "Đầu ra thông thường" },
  stderr: { label: "stderr", description: "Đầu ra lỗi" },
  state: { label: "trạng thái", description: "Thông báo trạng thái từ runtime" },
  error: { label: "lỗi", description: "Lỗi do runtime báo" },
};

export const TRUNCATED_LINE_TEXT = "đã cắt bớt";

/** Distance (px) from the bottom within which the view still counts as "at the end". */
export const NEAR_BOTTOM_PX = 24;

export type ScrollMetrics = { scrollTop: number; clientHeight: number; scrollHeight: number };

export const isNearBottom = (metrics: ScrollMetrics, threshold = NEAR_BOTTOM_PX): boolean =>
  metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold;

/** Following the end switches off when the reader scrolls up; it never switches itself back on. */
export const followAfterScroll = (follow: boolean, metrics: ScrollMetrics): boolean =>
  follow && isNearBottom(metrics);
