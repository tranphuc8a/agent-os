import type { TableProps } from "antd";
import type { TaskStatusRecord } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { TaskStatusBadge } from "./TaskBadges.js";
import { formatDateTime, shortId, STATUS_SOURCE_LABELS } from "./tasksView.js";

export const NO_HISTORY_TEXT = "Chưa có lịch sử chuyển trạng thái.";

export function relatedParts(record: TaskStatusRecord): string[] {
  const parts: string[] = [];
  if (record.agentId !== undefined) parts.push(`agent ${shortId(record.agentId)}`);
  if (record.runId !== undefined) parts.push(`run ${shortId(record.runId)}`);
  if (record.sessionId !== undefined) parts.push(`session ${shortId(record.sessionId)}`);
  if (record.relatedTaskId !== undefined) parts.push(`task tiên quyết ${shortId(record.relatedTaskId)}`);
  return parts;
}

export function Transition({ record }: { record: TaskStatusRecord }) {
  return (
    <span className="task-transition">
      {record.from === null ? <span className="ui-muted">Tạo mới</span> : <TaskStatusBadge lifecycle={record.from} />}
      <span aria-hidden="true"> → </span>
      <span className="ui-sr-only"> đến </span>
      <TaskStatusBadge lifecycle={record.to} />
    </span>
  );
}

const Reason = ({ record }: { record: TaskStatusRecord }) =>
  record.reason ?? <span className="ui-muted">Không ghi lý do</span>;

const Related = ({ record }: { record: TaskStatusRecord }) => {
  const parts = relatedParts(record);
  return parts.length === 0 ? <span className="ui-muted">—</span> : <>{parts.join(", ")}</>;
};

const Moment = ({ record }: { record: TaskStatusRecord }) => (
  <time dateTime={record.occurredAt}>{formatDateTime(record.occurredAt)}</time>
);

export const HISTORY_COLUMNS: NonNullable<TableProps<TaskStatusRecord>["columns"]> = [
  { title: "Thời điểm", key: "when", render: (_, record) => <Moment record={record} /> },
  { title: "Chuyển", key: "transition", render: (_, record) => <Transition record={record} /> },
  { title: "Nguồn", key: "source", render: (_, record) => STATUS_SOURCE_LABELS[record.source] },
  { title: "Lý do", key: "reason", render: (_, record) => <span className="task-wrap"><Reason record={record} /></span> },
  { title: "Liên quan", key: "related", responsive: ["lg"], render: (_, record) => <Related record={record} /> },
];

/** Narrow-screen row: when and transition first, then source, reason and related ids as labelled lines. */
export function HistoryCard({ record }: { record: TaskStatusRecord }) {
  return (
    <div className="task-card">
      <div className="task-card__head">
        <Moment record={record} />
      </div>
      <Transition record={record} />
      <dl className="task-card__facts">
        <div>
          <dt>Nguồn</dt>
          <dd>{STATUS_SOURCE_LABELS[record.source]}</dd>
        </div>
        <div>
          <dt>Lý do</dt>
          <dd className="task-wrap"><Reason record={record} /></dd>
        </div>
        <div>
          <dt>Liên quan</dt>
          <dd><Related record={record} /></dd>
        </div>
      </dl>
    </div>
  );
}

/** Append-only status history (TK-007): when, from/to, who caused it and the related ids. */
export function HistoryList({ history }: { history: readonly TaskStatusRecord[] }) {
  if (history.length === 0) return <EmptyState description={NO_HISTORY_TEXT} />;
  return (
    <ResponsiveTable
      label="Lịch sử chuyển trạng thái, cũ nhất trước"
      rows={history}
      rowKey={(record) => record.historyId}
      columns={HISTORY_COLUMNS}
      renderCard={(record) => <HistoryCard record={record} />}
    />
  );
}
