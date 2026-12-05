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
    <section className="card projects-confirm" aria-labelledby="path-confirm-heading">
      <h3 id="path-confirm-heading">Xác nhận lại đường dẫn workspace</h3>
      <p>
        Đường dẫn thực do backend xác định: <code className="projects-path">{canonicalPath}</code>
      </p>
      <p>{CONFIRM_PATH_CONSEQUENCE_TEXT}</p>
      <div className="btn-row">
        <button type="button" className="btn" disabled={pending} onClick={onConfirm}>
          {pending ? "Đang xác nhận…" : "Xác nhận dùng đường dẫn này"}
        </button>
      </div>
    </section>
  );
}
