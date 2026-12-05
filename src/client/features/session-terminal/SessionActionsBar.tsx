import { EditOutlined, InboxOutlined, PauseCircleOutlined, PoweroffOutlined, ReloadOutlined } from "@ant-design/icons";
import { Button, Popconfirm } from "antd";
import type { Session } from "../../../shared/contracts/index.js";
import { sessionActions, UNSUPPORTED_NATIVE_CONTROLS, UNSUPPORTED_NATIVE_NOTE, UNSUPPORTED_NATIVE_TEXT } from "./sessionsView.js";
import "./session-terminal.css";

export const STOP_CONFIRM_TEXT =
  "Runtime sẽ được yêu cầu dừng. Phiên chỉ chuyển sang «Đã dừng» khi runtime xác nhận; nếu không, trạng thái cũ được giữ nguyên.";
export const ARCHIVE_CONFIRM_TEXT = "Phiên đã lưu trữ chỉ còn để xem lại và không thể mở lại.";

export type SessionActionsBarProps = {
  session: Pick<Session, "lifecycle">;
  stopping: boolean;
  archiving: boolean;
  onRename: () => void;
  onStop: () => void;
  onArchive: () => void;
  onReload: () => void;
};

/** Header buttons of a session. Every locked action says why, in text next to the buttons (not only in a tooltip). */
export function SessionActionButtons({ session, stopping, archiving, onRename, onStop, onArchive, onReload }: SessionActionsBarProps) {
  const actions = sessionActions(session.lifecycle);
  return (
    <>
      <Button icon={<EditOutlined aria-hidden />} onClick={onRename}>
        Đổi tên
      </Button>
      <Popconfirm
        title="Dừng phiên này?"
        description={STOP_CONFIRM_TEXT}
        okText="Dừng phiên"
        cancelText="Không dừng"
        okButtonProps={{ danger: true }}
        disabled={!actions.stop.enabled}
        onConfirm={onStop}
      >
        <Button danger icon={<PoweroffOutlined aria-hidden />} disabled={!actions.stop.enabled} loading={stopping}>
          Dừng
        </Button>
      </Popconfirm>
      <Popconfirm
        title="Lưu trữ phiên này?"
        description={ARCHIVE_CONFIRM_TEXT}
        okText="Lưu trữ"
        cancelText="Hủy"
        disabled={!actions.archive.enabled}
        onConfirm={onArchive}
      >
        <Button icon={<InboxOutlined aria-hidden />} disabled={!actions.archive.enabled} loading={archiving}>
          Lưu trữ
        </Button>
      </Popconfirm>
      <Button icon={<ReloadOutlined aria-hidden />} onClick={onReload}>
        Làm mới
      </Button>
    </>
  );
}

export function LockedActionNotes({ session }: { session: Pick<Session, "lifecycle"> }) {
  const actions = sessionActions(session.lifecycle);
  const notes: { label: string; reason: string }[] = [];
  if (!actions.stop.enabled) notes.push({ label: "Dừng", reason: actions.stop.reason });
  if (!actions.archive.enabled) notes.push({ label: "Lưu trữ", reason: actions.archive.reason });
  if (notes.length === 0) return null;
  return (
    <ul className="st-locks" aria-label="Lý do một số thao tác bị khóa">
      {notes.map((note) => (
        <li key={note.label}>
          <strong>{note.label}:</strong> {note.reason}
        </li>
      ))}
    </ul>
  );
}

/** Fork / pause / resume are P1 and need verified runtime capability: shown, but never usable. */
export function NativeControlsNote() {
  return (
    <div>
      <div className="st-native">
        {UNSUPPORTED_NATIVE_CONTROLS.map((control) => (
          <Button key={control.key} disabled icon={<PauseCircleOutlined aria-hidden />}>
            {control.label} — {UNSUPPORTED_NATIVE_TEXT}
          </Button>
        ))}
      </div>
      <p className="st-composer__hint">{UNSUPPORTED_NATIVE_NOTE}</p>
    </div>
  );
}
