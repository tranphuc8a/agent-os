import type { AgentSnapshot } from "../../../shared/contracts/index.js";
import { EVIDENCE_STATUS_LABELS, formatDateTime, shortId } from "./agentsView.js";
import { NOT_SET_TEXT } from "./AgentList.js";
import "./agents.css";

export const NO_SNAPSHOTS_TEXT =
  "Agent này chưa có snapshot nào. Snapshot được tạo khi một session hoặc run bắt đầu dùng agent.";

const SNAPSHOT_STATE_LABELS: Record<AgentSnapshot["lifecycle"], string> = {
  created: "Mới tạo",
  immutable: "Bất biến",
};

export function SnapshotList({ snapshots }: { snapshots: readonly AgentSnapshot[] }) {
  if (snapshots.length === 0) return <p className="muted">{NO_SNAPSHOTS_TEXT}</p>;
  return (
    <div className="table-wrap">
      <table className="agent-table">
        <caption className="visually-hidden">
          {String(snapshots.length)} snapshot chỉ đọc của agent; chỉnh sửa agent không thay đổi snapshot
        </caption>
        <thead>
          <tr>
            <th scope="col">Mã</th>
            <th scope="col">Tạo lúc</th>
            <th scope="col">Trạng thái</th>
            <th scope="col">Runtime / model</th>
            <th scope="col">Bằng chứng runtime</th>
            <th scope="col">Nội dung</th>
          </tr>
        </thead>
        <tbody>
          {snapshots.map((snapshot) => (
            <tr key={snapshot.snapshotId}>
              <th scope="row"><code>{shortId(snapshot.snapshotId)}</code></th>
              <td><time dateTime={snapshot.createdAt}>{formatDateTime(snapshot.createdAt)}</time></td>
              <td>{SNAPSHOT_STATE_LABELS[snapshot.lifecycle]}</td>
              <td>
                <code>{snapshot.runtimeId}</code> / {snapshot.model === undefined ? NOT_SET_TEXT : <code>{snapshot.model}</code>}
              </td>
              <td>
                {snapshot.runtimeEvidence.length === 0
                  ? "Không có bằng chứng"
                  : snapshot.runtimeEvidence
                      .map((evidence) => `${EVIDENCE_STATUS_LABELS[evidence.status]} (${evidence.source})`)
                      .join("; ")}
              </td>
              <td>
                <details>
                  <summary>Xem cấu hình đã lưu</summary>
                  <dl className="agent-facts">
                    <dt>Tên</dt>
                    <dd>{snapshot.name}</dd>
                    <dt>Vai trò</dt>
                    <dd>{snapshot.roleDescription === "" ? NOT_SET_TEXT : snapshot.roleDescription}</dd>
                    <dt>Chỉ dẫn</dt>
                    <dd><pre className="agent-pre">{snapshot.instructions === "" ? NOT_SET_TEXT : snapshot.instructions}</pre></dd>
                  </dl>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
