import { SendOutlined } from "@ant-design/icons";
import { Alert, Button, Input } from "antd";
import { useId, type KeyboardEvent } from "react";
import { SESSION_PROMPT_MAX_LENGTH, type SessionLifecycle } from "../../../shared/contracts/index.js";
import { sessionActions } from "./sessionsView.js";
import "./session-terminal.css";

export const SEND_SHORTCUT_HINT = "Ctrl+Enter (hoặc Cmd+Enter) để gửi.";

export type MessageComposerProps = {
  lifecycle: SessionLifecycle;
  draft: string;
  onDraftChange: (draft: string) => void;
  busy: boolean;
  /** Validation text of the last attempt (blank message, too long). */
  error?: string | undefined;
  onSend: () => void;
};

/** `session.continue`: available only while the session is waiting; otherwise the reason is written next to the box. */
export function MessageComposer({ lifecycle, draft, onDraftChange, busy, error, onSend }: MessageComposerProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const send = sessionActions(lifecycle).send;
  const locked = !send.enabled;

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!locked && !busy) onSend();
  }

  return (
    <div className="st-composer">
      {send.enabled ? null : (
        <Alert className="st-composer__reason" type="info" showIcon role="none" title="Chưa gửi được tin nhắn" description={send.reason} />
      )}
      <label htmlFor={`${id}-input`} className="ui-sr-only">
        Tin nhắn gửi tiếp cho phiên
      </label>
      <Input.TextArea
        id={`${id}-input`}
        value={draft}
        onChange={(event) => {
          onDraftChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
        disabled={locked}
        rows={4}
        count={{ show: true, max: SESSION_PROMPT_MAX_LENGTH }}
        status={error === undefined ? undefined : "error"}
        placeholder={locked ? "Chưa gửi được tin nhắn ở trạng thái hiện tại" : "Nhập tin nhắn cho agent…"}
        aria-describedby={hintId}
        aria-invalid={error === undefined ? undefined : true}
      />
      {error === undefined ? null : <p className="st-live__error">{error}</p>}
      <div className="st-composer__actions">
        <Button
          type="primary"
          icon={<SendOutlined aria-hidden />}
          loading={busy}
          disabled={locked}
          onClick={onSend}
        >
          Gửi tin nhắn
        </Button>
        <span id={hintId} className="st-composer__hint">
          {locked ? "Nút gửi bị khóa vì lý do nêu ở trên." : SEND_SHORTCUT_HINT} Nếu gửi lỗi, nội dung được giữ lại.
        </span>
      </div>
    </div>
  );
}
