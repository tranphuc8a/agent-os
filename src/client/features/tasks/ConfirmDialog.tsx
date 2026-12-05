import { Alert, Button, Modal } from "antd";
import { useRef } from "react";

export const CONFIRM_TITLE_ID = "task-confirm-title";
export const CONFIRM_BODY_ID = "task-confirm-body";

type Props = {
  title: string;
  lines: readonly string[];
  confirmLabel: string;
  busyLabel: string;
  cancelLabel: string;
  busy: boolean;
  /** Red confirm button for an action that cannot be undone (cancelling a task). */
  destructive?: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** What the dialog says: the consequence lines and the last error. Kept apart so it can be rendered without a portal. */
export function ConfirmDialogBody({ lines, error }: Pick<Props, "lines" | "error">) {
  return (
    <div id={CONFIRM_BODY_ID}>
      <ul className="task-confirm-lines">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {error === null ? null : <Alert type="error" showIcon role="alert" title={error} />}
    </div>
  );
}

/**
 * Modal confirmation (UI-005) on the antd Modal: it traps focus, closes on Esc and gives focus back
 * to the opener. The safe choice (cancel) takes focus first; nothing can be dismissed while sending.
 */
export function ConfirmDialog({ title, lines, confirmLabel, busyLabel, cancelLabel, busy, destructive = false, error, onConfirm, onCancel }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      open
      centered
      destroyOnHidden
      width={520}
      title={<span id={CONFIRM_TITLE_ID}>{title}</span>}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: !busy }}
      afterOpenChange={(open) => {
        if (open) cancelRef.current?.focus();
      }}
      onCancel={onCancel}
      footer={
        <>
          <Button ref={cancelRef} disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button type="primary" danger={destructive} loading={busy} onClick={onConfirm}>
            {busy ? busyLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <ConfirmDialogBody lines={lines} error={error} />
    </Modal>
  );
}
