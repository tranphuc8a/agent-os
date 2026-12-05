import { Descriptions } from "antd";
import type { WorkspaceInspection } from "../../../shared/contracts/index.js";
import { useIsMd } from "../../ui/useMediaQuery.js";
import { PathText } from "./PathText.js";
import { AccessibilityBadge } from "./StatusBadges.js";
import { describeReason, describeSymlink } from "./projectModel.js";

/** Evidence of one real filesystem inspection, exactly as the backend reported it. */
export function InspectionResult({ inspection }: { inspection: WorkspaceInspection }) {
  const { check } = inspection;
  const wide = useIsMd();
  return (
    <Descriptions
      size="small"
      bordered
      layout={wide ? "horizontal" : "vertical"}
      column={{ xs: 1, md: 2 }}
      className="projects-descriptions"
      items={[
        { key: "state", span: "filled", label: "Trạng thái workspace", children: <AccessibilityBadge value={check.accessibility} /> },
        { key: "reason", span: "filled", label: "Lý do", children: describeReason(inspection.reason) },
        { key: "requested", span: "filled", label: "Đường dẫn đã gửi", children: <PathText path={check.requestedPath} /> },
        ...(check.canonicalPath === undefined
          ? []
          : [
              {
                key: "canonical",
                span: "filled" as const,
                label: "Đường dẫn chuẩn hóa do backend xác định",
                children: <PathText path={check.canonicalPath} />,
              },
            ]),
        { key: "symlink", label: "Liên kết tượng trưng", children: describeSymlink(check.symlink) },
        { key: "inside", label: "Nằm trong phạm vi workspace", children: check.insideWorkspace ? "Có" : "Không" },
      ]}
    />
  );
}
