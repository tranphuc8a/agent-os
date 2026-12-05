import type { TaskStatusRecord } from "../../../shared/contracts/index.js";
import { TaskStatusBadge } from "./TaskBadges.js";
import { formatDateTime, shortId, STATUS_SOURCE_LABELS } from "./tasksView.js";
import "./tasks.css";

export const NO_HISTORY_TEXT = "Chưa có lịch sử chuyển trạng thái.";

function related(record: TaskStatusRecord): string[] {
  const parts: string[] = [];
  if (record.agentId !== undefined) parts.push(`agent ${shortId(record.agentId)}`);
  if (record.runId !== undefined) parts.push(`run ${shortId(record.runId)}`);
  if (record.sessionId !== undefined) parts.push(`session ${shortId(record.sessionId)}`);
  if (record.relatedTaskId !== undefined) parts.push(`task tiên quyết ${shortId(record.relatedTaskId)}`);
  return parts;
}

/** Append-only status history (TK-007): when, from/to, who caused it and the related ids. */
export function HistoryList({ history }: { history: readonly TaskStatusRecord[] }) {
  if (history.length === 0) return <p className="muted">{NO_HISTORY_TEXT}</p>;
  return (
    <div className="table-wrap">
      <table className="task-table">
        <caption className="visually-hidden">Lịch sử chuyển trạng thái, cũ nhất trước</caption>
        <thead>
          <tr>
            <th scope="col">Thời điểm</th>
            <th scope="col">Chuyển</th>
            <th scope="col">Nguồn</th>
            <th scope="col">Lý do</th>
            <th scope="col">Liên quan</th>
          </tr>
        </thead>
        <tbody>
          {history.map((record) => (
            <tr key={record.historyId}>
              <th scope="row"><time dateTime={record.occurredAt}>{formatDateTime(record.occurredAt)}</time></th>
              <td>
                {record.from === null ? <span className="muted">Tạo mới</span> : <TaskStatusBadge lifecycle={record.from} />}
                <span aria-hidden="true"> → </span>
                <span className="visually-hidden"> đến </span>
                <TaskStatusBadge lifecycle={record.to} />
              </td>
              <td>{STATUS_SOURCE_LABELS[record.source]}</td>
              <td className="task-table__reason">{record.reason ?? <span className="muted">Không ghi lý do</span>}</td>
              <td>{related(record).join(", ") === "" ? <span className="muted">—</span> : related(record).join(", ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
