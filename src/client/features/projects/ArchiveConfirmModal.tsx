import { Modal } from "antd";
import { ARCHIVE_CONSEQUENCE_TEXT } from "./projectModel.js";

export const ARCHIVE_CONFIRM_LABEL = "Xác nhận lưu trữ";
export const ARCHIVE_CANCEL_LABEL = "Hủy";

type Props = {
  open: boolean;
  projectName: string;
  pending: "archive" | "other" | null;
  onConfirm: () => void;
  onCancel: () => void;
  onClosed: () => void;
};

export function ArchiveConfirmBody() {
  return <p>{ARCHIVE_CONSEQUENCE_TEXT}</p>;
}

/** Archive is destructive for access (the workspace grant is revoked), so it needs an explicit second step. */
export function ArchiveConfirmModal({ open, projectName, pending, onConfirm, onCancel, onClosed }: Props) {
  const busy = pending !== null;
  return (
    <Modal
      open={open}
      title={`Xác nhận lưu trữ project “${projectName}”`}
      okText={pending === "archive" ? "Đang lưu trữ…" : ARCHIVE_CONFIRM_LABEL}
      cancelText={ARCHIVE_CANCEL_LABEL}
      okButtonProps={{ danger: true, disabled: busy, loading: pending === "archive" }}
      cancelButtonProps={{ disabled: busy }}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: false }}
      destroyOnHidden
      afterClose={onClosed}
      onOk={onConfirm}
      onCancel={onCancel}
    >
      <ArchiveConfirmBody />
    </Modal>
  );
}
