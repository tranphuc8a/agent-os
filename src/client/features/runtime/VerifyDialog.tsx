import { Alert, Button, Checkbox, Modal, type CheckboxRef } from "antd";
import { useRef, useState, type Ref } from "react";
import type { RuntimeDescriptor } from "../../../shared/contracts/index.js";
import {
  canConfirmVerify,
  VERIFY_ACK_LABEL,
  VERIFY_CONFIRM_LABEL,
  VERIFY_COST_WARNING,
  VERIFY_DIALOG_LINES,
} from "./verifyFlow.js";

export const VERIFY_DIALOG_BODY_ID = "runtime-verify-body";
export const VERIFY_ACK_ID = "runtime-verify-ack";

type BodyProps = {
  acknowledged: boolean;
  onAcknowledge: (value: boolean) => void;
};

/** What the dialog says: the cost warning, what will happen, and the explicit acknowledgement. */
export function VerifyDialogBody({ acknowledged, onAcknowledge, checkboxRef }: BodyProps & { checkboxRef?: Ref<CheckboxRef> }) {
  return (
    <div id={VERIFY_DIALOG_BODY_ID}>
      <Alert className="runtime-verify-cost" type="warning" showIcon role="note" title={VERIFY_COST_WARNING} />
      <ul className="runtime-verify-lines">
        {VERIFY_DIALOG_LINES.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Checkbox
        id={VERIFY_ACK_ID}
        ref={checkboxRef}
        checked={acknowledged}
        onChange={(event) => {
          onAcknowledge(event.target.checked);
        }}
      >
        {VERIFY_ACK_LABEL}
      </Checkbox>
    </div>
  );
}

type Props = {
  runtime: RuntimeDescriptor;
  busy: boolean;
  /** Called only after the acknowledgement is ticked and the confirm button is pressed. */
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Cost confirmation for the paid verification session. Mounted only while open, so the
 * acknowledgement starts unticked every time. The checkbox takes focus first; Esc cancels.
 */
export function VerifyDialog({ runtime, busy, onConfirm, onCancel }: Props) {
  const [acknowledged, setAcknowledged] = useState(false);
  const checkboxRef = useRef<CheckboxRef>(null);
  const live = canConfirmVerify(acknowledged, busy);
  return (
    <Modal
      open
      centered
      destroyOnHidden
      width={560}
      title={`Kiểm chứng khả năng của ${runtime.name}?`}
      onCancel={onCancel}
      afterOpenChange={(open) => {
        if (open) checkboxRef.current?.focus();
      }}
      footer={
        <>
          <Button onClick={onCancel}>Quay lại</Button>
          <Button
            type="primary"
            disabled={!live}
            onClick={() => {
              if (live) onConfirm();
            }}
          >
            {VERIFY_CONFIRM_LABEL}
          </Button>
        </>
      }
    >
      <VerifyDialogBody acknowledged={acknowledged} onAcknowledge={setAcknowledged} checkboxRef={checkboxRef} />
    </Modal>
  );
}
