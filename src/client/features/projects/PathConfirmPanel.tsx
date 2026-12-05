import { CheckOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import { PathText } from "./PathText.js";
import { CONFIRM_PATH_CONSEQUENCE_TEXT } from "./projectModel.js";

/** Offered when the target of the workspace path moved: the user re-confirms the canonical path the backend found. */
export function PathConfirmPanel({
  canonicalPath,
  pending,
  onConfirm,
}: {
  canonicalPath: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  return (
    <section className="projects-confirm" aria-labelledby="path-confirm-heading">
      <Alert
        type="warning"
        showIcon
        role="group"
        title={<h3 id="path-confirm-heading" className="projects-confirm__title">Xác nhận lại đường dẫn workspace</h3>}
        description={
          <div className="projects-confirm__body">
            <p>
              Đường dẫn thực do backend xác định: <PathText path={canonicalPath} />
            </p>
            <p>{CONFIRM_PATH_CONSEQUENCE_TEXT}</p>
            <Button type="primary" icon={<CheckOutlined aria-hidden />} disabled={pending} loading={pending} onClick={onConfirm}>
              {pending ? "Đang xác nhận…" : "Xác nhận dùng đường dẫn này"}
            </Button>
          </div>
        }
      />
    </section>
  );
}
