import { useEffect, useRef, type UIEvent } from "react";
import { Button, Switch } from "antd";
import type { SessionOutputLine } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { describeError } from "../runtime/runtimeView.js";
import { firstLoaded, hasOlder, lastLoaded, pendingNewer, type OutputState } from "./outputBuffer.js";
import { followAfterScroll, OUTPUT_TYPE_VIEWS, sanitizeTerminalText, TRUNCATED_LINE_TEXT } from "./terminalText.js";
import "./session-terminal.css";

export const OUTPUT_LOADING_TEXT = "Đang tải output…";
export const OUTPUT_EMPTY_TEXT =
  "Chưa có output. Output chỉ hiện khi runtime ghi ra; chữ trong output không làm đổi trạng thái phiên.";
export const OUTPUT_PLAIN_TEXT_NOTE =
  "Output hiển thị dưới dạng văn bản thuần: mã điều khiển (ví dụ ESC của màu ANSI) được hiện thành ký hiệu thay vì được thực thi.";

export function OutputLineRow({ line }: { line: SessionOutputLine }) {
  const view = OUTPUT_TYPE_VIEWS[line.outputType];
  return (
    <li className={`st-line st-line--${line.outputType}`} data-sequence={line.sequence}>
      <span className="st-line__seq">
        <span className="ui-sr-only">Dòng </span>
        {line.sequence}
      </span>
      <span className="st-line__type" title={view.description}>
        {view.label}
        <span className="ui-sr-only">:</span>
      </span>
      <span className="st-line__text">
        {sanitizeTerminalText(line.text)}
        {line.truncated === true ? <span className="st-line__mark">{TRUNCATED_LINE_TEXT}</span> : null}
      </span>
    </li>
  );
}

export function summarizeWindow(state: OutputState): string {
  if (state.lines.length === 0) return state.latest > 0 ? `Phiên có ${String(state.latest)} dòng output, chưa tải dòng nào.` : "Chưa có dòng output.";
  return `Đang hiển thị ${String(state.lines.length)} dòng (từ dòng ${String(firstLoaded(state))} đến ${String(lastLoaded(state))}) trong tổng ${String(Math.max(state.latest, lastLoaded(state)))} dòng đã biết.`;
}

export type TerminalPanelProps = {
  state: OutputState;
  phase: "loading" | "ready" | "error";
  error: ApiClientError | null;
  working: boolean;
  follow: boolean;
  onFollowChange: (follow: boolean) => void;
  onLoadOlder: () => void;
  onLoadNewer: () => void;
  onJumpToEnd: () => void;
  onRetry: () => void;
};

/**
 * Terminal-style, read-only view of a session's output: plain text only, wraps inside its own frame,
 * labelled stdout/stderr/trạng thái/lỗi, with explicit controls for the part that is not in memory.
 */
export function TerminalPanel({
  state,
  phase,
  error,
  working,
  follow,
  onFollowChange,
  onLoadOlder,
  onLoadNewer,
  onJumpToEnd,
  onRetry,
}: TerminalPanelProps) {
  const frame = useRef<HTMLDivElement>(null);
  const newest = lastLoaded(state);
  useEffect(() => {
    const element = frame.current;
    if (follow && element !== null) element.scrollTop = element.scrollHeight;
  }, [follow, newest, state.lines.length]);

  function onScroll(event: UIEvent<HTMLDivElement>): void {
    const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
    if (follow && !followAfterScroll(follow, { scrollTop, clientHeight, scrollHeight })) onFollowChange(false);
  }

  const missingNewer = pendingNewer(state);
  const showOlder = hasOlder(state);
  return (
    <div>
      <div className="st-toolbar">
        <p className="st-toolbar__summary">{summarizeWindow(state)}</p>
        <label className="st-toolbar__follow">
          <Switch size="small" checked={follow} onChange={onFollowChange} aria-label="Tự cuộn xuống cuối khi có output mới" />
          <span>Tự cuộn xuống cuối</span>
        </label>
      </div>
      {showOlder ? (
        <div className="st-edge">
          <span>Còn dòng cũ hơn chưa tải (từ dòng 1 đến {String(firstLoaded(state) - 1)}).</span>
          <Button size="small" loading={working} onClick={onLoadOlder}>
            Tải thêm cũ hơn
          </Button>
        </div>
      ) : null}
      <div
        ref={frame}
        className="st-terminal"
        role="region"
        aria-label="Output của phiên (văn bản thuần, chỉ đọc)"
        tabIndex={0}
        onScroll={onScroll}
      >
        {state.lines.length === 0 ? (
          <p className="st-terminal__empty">{phase === "loading" ? OUTPUT_LOADING_TEXT : OUTPUT_EMPTY_TEXT}</p>
        ) : (
          <ol className="st-terminal__lines">
            {state.lines.map((line) => (
              <OutputLineRow key={line.sequence} line={line} />
            ))}
          </ol>
        )}
      </div>
      {missingNewer > 0 ? (
        <div className="st-edge">
          <span>
            {state.detached
              ? `Còn ${String(missingNewer)} dòng mới hơn chưa tải (đang xem phần cũ).`
              : `Còn ${String(missingNewer)} dòng mới chưa tải xong${working ? "" : " — đang tải thêm"}.`}
          </span>
          {state.detached ? (
            <>
              <Button size="small" loading={working} onClick={onLoadNewer}>
                Tải thêm mới hơn
              </Button>
              <Button size="small" onClick={onJumpToEnd}>
                Về cuối
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {error === null ? null : (
        <div className="st-edge" role="alert">
          <span>Không đọc được output: {describeError(error)}</span>
          <Button size="small" onClick={onRetry}>
            Thử lại
          </Button>
        </div>
      )}
      <p className="st-composer__hint">{OUTPUT_PLAIN_TEXT_NOTE}</p>
    </div>
  );
}
