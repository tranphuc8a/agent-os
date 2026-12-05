import { useEffect, useRef } from "react";
import "./tasks.css";

type Props = {
  title: string;
  lines: readonly string[];
  confirmLabel: string;
  busyLabel: string;
  cancelLabel: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Modal confirmation (UI-005). Native <dialog> traps focus and handles Esc; Cancel is focused first. */
export function ConfirmDialog({ title, lines, confirmLabel, busyLabel, cancelLabel, busy, error, onConfirm, onCancel }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return undefined;
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="task-dialog"
      aria-labelledby="task-confirm-title"
      aria-describedby="task-confirm-body"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id="task-confirm-title">{title}</h2>
      <div id="task-confirm-body">
        <ul>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {error === null ? null : <p className="result result--error" role="alert">{error}</p>}
      <div className="btn-row">
        <button type="button" className="btn" disabled={busy} onClick={onConfirm}>
          {busy ? busyLabel : confirmLabel}
        </button>
        <button type="button" className="btn btn--secondary" ref={cancelRef} disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </button>
      </div>
    </dialog>
  );
}
