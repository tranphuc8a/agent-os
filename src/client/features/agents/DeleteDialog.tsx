import { useEffect, useRef } from "react";
import type { AgentConfig } from "../../../shared/contracts/index.js";
import { deleteImpactLines } from "./agentsView.js";
import "./agents.css";

type Props = {
  agent: AgentConfig;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Modal confirmation (UI-005). Native <dialog> traps focus and handles Esc; Cancel is focused first. */
export function DeleteDialog({ agent, busy, error, onConfirm, onCancel }: Props) {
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
      className="agent-dialog"
      aria-labelledby="agent-delete-title"
      aria-describedby="agent-delete-body"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id="agent-delete-title">Xóa agent «{agent.name}»?</h2>
      <div id="agent-delete-body">
        <ul>
          {deleteImpactLines(agent).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {error === null ? null : <p className="result result--error" role="alert">{error}</p>}
      <div className="btn-row">
        <button type="button" className="btn btn--danger" disabled={busy} onClick={onConfirm}>
          {busy ? "Đang xóa…" : "Xóa agent"}
        </button>
        <button type="button" className="btn btn--secondary" ref={cancelRef} disabled={busy} onClick={onCancel}>
          Hủy, giữ lại
        </button>
      </div>
    </dialog>
  );
}
