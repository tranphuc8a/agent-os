import { Alert, Modal } from "antd";
import type { AgentConfig } from "../../../shared/contracts/index.js";
import { deleteImpactLines } from "./agentsView.js";

export const DELETE_CONFIRM_LABEL = "Xóa agent";
const CANCEL_BUTTON_ID = "agent-delete-cancel";
export const DELETE_CANCEL_LABEL = "Hủy, giữ lại";

type Props = {
  agent: AgentConfig;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

export function DeleteImpact({ agent, error }: { agent: AgentConfig; error: string | null }) {
  return (
    <>
      <ul className="agents-impact">
        {deleteImpactLines(agent).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {error === null ? null : <Alert type="error" showIcon role="alert" title={error} />}
    </>
  );
}

/**
 * Modal confirmation (UI-005). antd Modal traps focus, closes on Esc (unless busy) and the caller
 * returns focus to the delete button; the safe option "Hủy, giữ lại" is focused first.
 */
export function DeleteDialog({ agent, busy, error, onConfirm, onCancel }: Props) {
  return (
    <Modal
      open
      title={`Xóa agent «${agent.name}»?`}
      okText={busy ? "Đang xóa…" : DELETE_CONFIRM_LABEL}
      cancelText={DELETE_CANCEL_LABEL}
      okButtonProps={{ danger: true, disabled: busy, loading: busy }}
      cancelButtonProps={{ id: CANCEL_BUTTON_ID, disabled: busy }}
      afterOpenChange={(opened) => {
        if (opened) document.getElementById(CANCEL_BUTTON_ID)?.focus();
      }}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: false }}
      onOk={onConfirm}
      onCancel={onCancel}
    >
      <DeleteImpact agent={agent} error={error} />
    </Modal>
  );
}
