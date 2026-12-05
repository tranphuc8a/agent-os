import { Alert, Button, Space, type TableProps } from "antd";
import type { AcceptanceCriterion, AgentConfig, Dependency, TaskView } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { DependencyBadge, TaskStatusBadge } from "./TaskBadges.js";
import { RoleList } from "./RoleList.js";
import {
  criteriaCount,
  criteriaText,
  dependencyReason,
  dependencySummary,
  dependencySummaryText,
  dispatchText,
  PRIORITY_LABELS,
  roleGroups,
} from "./tasksView.js";

export const EMPTY_LIST_TEXT =
  "Project này chưa có task nào khớp bộ lọc. Hãy tạo task mới hoặc đổi từ khóa và bộ lọc.";

export type TaskRowContext = {
  criteria: readonly AcceptanceCriterion[];
  dependencies: readonly Dependency[];
  agents: ReadonlyMap<string, AgentConfig>;
  selectedId: string | null;
  onSelect: (taskId: string) => void;
};

function TitleCell({ task, selected }: { task: TaskView; selected: boolean }) {
  return (
    <span className="task-wrap">
      <strong>{task.title}</strong>
      {selected ? <span className="ui-muted"> (đang xem)</span> : null}
    </span>
  );
}

function DependencyCell({ task, context }: { task: TaskView; context: TaskRowContext }) {
  const summary = dependencySummary(task.taskId, context.dependencies);
  return (
    <div className="task-deps-cell">
      <div>{dependencySummaryText(summary)}</div>
      {summary.open.length === 0 ? null : (
        <ul className="task-reasons">
          {summary.open.map((dependency) => (
            <li key={dependency.dependencyId}>
              <DependencyBadge lifecycle={dependency.lifecycle} /> {dependencyReason(dependency)}
            </li>
          ))}
        </ul>
      )}
      <div className={task.dispatchEligible ? "task-dispatch task-dispatch--yes" : "task-dispatch"}>
        {dispatchText(task.dispatchEligible)}
      </div>
    </div>
  );
}

function DetailButton({ task, selected, onSelect }: { task: TaskView; selected: boolean; onSelect: (taskId: string) => void }) {
  return (
    <Button
      size="small"
      type={selected ? "primary" : "default"}
      aria-label={`Xem chi tiết task ${task.title}`}
      aria-pressed={selected}
      onClick={() => {
        onSelect(task.taskId);
      }}
    >
      Xem chi tiết
    </Button>
  );
}

export function taskColumns(context: TaskRowContext): NonNullable<TableProps<TaskView>["columns"]> {
  const selected = (task: TaskView): boolean => task.taskId === context.selectedId;
  return [
    { title: "Tiêu đề", key: "title", render: (_, task) => <TitleCell task={task} selected={selected(task)} /> },
    { title: "Trạng thái", key: "status", render: (_, task) => <TaskStatusBadge lifecycle={task.lifecycle} /> },
    { title: "Ưu tiên", key: "priority", render: (_, task) => PRIORITY_LABELS[task.priority] },
    {
      title: "Người phụ trách",
      key: "roles",
      responsive: ["xl"],
      render: (_, task) => <RoleList groups={roleGroups(task, context.agents)} />,
    },
    {
      title: "Tiêu chí nghiệm thu",
      key: "criteria",
      responsive: ["xxl"],
      render: (_, task) => <span className="task-cell-criteria">{criteriaText(criteriaCount(context.criteria, task.taskId))}</span>,
    },
    { title: "Phụ thuộc", key: "deps", responsive: ["xl"], render: (_, task) => <DependencyCell task={task} context={context} /> },
    {
      title: "Thao tác",
      key: "actions",
      render: (_, task) => <DetailButton task={task} selected={selected(task)} onSelect={context.onSelect} />,
    },
  ];
}

/** Narrow-screen row: title and status first, every other fact below as a labelled line. */
export function TaskRowCard({ task, context }: { task: TaskView; context: TaskRowContext }) {
  const selected = task.taskId === context.selectedId;
  return (
    <div className="task-card">
      <div className="task-card__head">
        <TitleCell task={task} selected={selected} />
      </div>
      <Space wrap size={[8, 4]}>
        <TaskStatusBadge lifecycle={task.lifecycle} />
        <span>Ưu tiên: {PRIORITY_LABELS[task.priority]}</span>
      </Space>
      <dl className="task-card__facts">
        <div>
          <dt>Người phụ trách</dt>
          <dd><RoleList groups={roleGroups(task, context.agents)} /></dd>
        </div>
        <div>
          <dt>Tiêu chí nghiệm thu</dt>
          <dd>{criteriaText(criteriaCount(context.criteria, task.taskId))}</dd>
        </div>
        <div>
          <dt>Phụ thuộc</dt>
          <dd><DependencyCell task={task} context={context} /></dd>
        </div>
      </dl>
      <DetailButton task={task} selected={selected} onSelect={context.onSelect} />
    </div>
  );
}

type Props = TaskRowContext & {
  tasks: readonly TaskView[];
  limit: number;
};

export function TaskList({ tasks, limit, ...context }: Props) {
  if (tasks.length === 0) return <EmptyState description={EMPTY_LIST_TEXT} />;
  return (
    <>
      <ResponsiveTable
        label={`${String(tasks.length)} task của project, sắp xếp theo thứ tự backend trả về`}
        rows={tasks}
        rowKey={(task) => task.taskId}
        columns={taskColumns(context)}
        renderCard={(task) => <TaskRowCard task={task} context={context} />}
      />
      {tasks.length >= limit ? (
        <Alert
          className="ui-notice task-limit-note"
          type="warning"
          showIcon
          role="status"
          title={`Đang hiển thị tối đa ${String(limit)} task; có thể còn task chưa hiện. Hãy tăng giới hạn hoặc thu hẹp bộ lọc.`}
        />
      ) : null}
    </>
  );
}
