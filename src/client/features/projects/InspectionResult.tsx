import type { WorkspaceInspection } from "../../../shared/contracts/index.js";
import { AccessibilityBadge } from "./StatusBadges.js";
import { describeReason, describeSymlink } from "./projectModel.js";

/** Evidence of one real filesystem inspection, exactly as the backend reported it. */
export function InspectionResult({ inspection }: { inspection: WorkspaceInspection }) {
  const { check } = inspection;
  return (
    <dl className="facts projects-facts">
      <div>
        <dt>Trạng thái workspace</dt>
        <dd><AccessibilityBadge value={check.accessibility} /></dd>
      </div>
      <div>
        <dt>Lý do</dt>
        <dd>{describeReason(inspection.reason)}</dd>
      </div>
      <div>
        <dt>Đường dẫn đã gửi</dt>
        <dd><code className="projects-path">{check.requestedPath}</code></dd>
      </div>
      {check.canonicalPath === undefined ? null : (
        <div>
          <dt>Đường dẫn chuẩn hóa do backend xác định</dt>
          <dd><code className="projects-path">{check.canonicalPath}</code></dd>
        </div>
      )}
      <div>
        <dt>Liên kết tượng trưng</dt>
        <dd>{describeSymlink(check.symlink)}</dd>
      </div>
      <div>
        <dt>Nằm trong phạm vi workspace</dt>
        <dd>{check.insideWorkspace ? "Có" : "Không"}</dd>
      </div>
    </dl>
  );
}
