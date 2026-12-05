import type { AcceptanceCriterion, AgentConfig, Dependency, TaskView } from "../../../shared/contracts/index.js";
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
import "./tasks.css";

export const EMPTY_LIST_TEXT =
  "Project này chưa có task nào khớp bộ lọc. Hãy tạo task mới hoặc đổi từ khóa và bộ lọc.";

type Props = {
  tasks: readonly TaskView[];
  criteria: readonly AcceptanceCriterion[];
  dependencies: readonly Dependency[];
  agents: ReadonlyMap<string, AgentConfig>;
  selectedId: string | null;
  limit: number;
  onSelect: (taskId: string) => void;
};

export function TaskList({ tasks, criteria, dependencies, agents, selectedId, limit, onSelect }: Props) {
  if (tasks.length === 0) return <p className="muted">{EMPTY_LIST_TEXT}</p>;
  return (
    <>
      <div className="table-wrap">
        <table className="task-table">
          <caption className="visually-hidden">
            {String(tasks.length)} task của project, sắp xếp theo thứ tự backend trả về
          </caption>
          <thead>
            <tr>
              <th scope="col">Tiêu đề</th>
              <th scope="col">Trạng thái</th>
              <th scope="col">Ưu tiên</th>
              <th scope="col">Người phụ trách</th>
              <th scope="col">Tiêu chí nghiệm thu</th>
              <th scope="col">Phụ thuộc</th>
              <th scope="col">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((task) => {
              const selected = task.taskId === selectedId;
              const summary = dependencySummary(task.taskId, dependencies);
              return (
                <tr key={task.taskId} className={selected ? "task-table__row--selected" : undefined}>
                  <th scope="row" className="task-table__title">
                    {task.title}
                    {selected ? <span className="muted"> (đang xem)</span> : null}
                  </th>
                  <td><TaskStatusBadge lifecycle={task.lifecycle} /></td>
                  <td>{PRIORITY_LABELS[task.priority]}</td>
                  <td><RoleList groups={roleGroups(task, agents)} /></td>
                  <td>{criteriaText(criteriaCount(criteria, task.taskId))}</td>
                  <td>
                    <p className="task-table__line">{dependencySummaryText(summary)}</p>
                    {summary.open.length === 0 ? null : (
                      <ul className="task-reasons">
                        {summary.open.map((dependency) => (
                          <li key={dependency.dependencyId}>
                            <DependencyBadge lifecycle={dependency.lifecycle} /> {dependencyReason(dependency)}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="task-table__line">
                      <span className={task.dispatchEligible ? "task-dispatch task-dispatch--yes" : "task-dispatch"}>
                        {dispatchText(task.dispatchEligible)}
                      </span>
                    </p>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      aria-label={`Xem chi tiết task ${task.title}`}
                      aria-pressed={selected}
                      onClick={() => { onSelect(task.taskId); }}
                    >
                      Xem chi tiết
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {tasks.length >= limit ? (
        <p className="notice" role="status">
          Đang hiển thị tối đa {String(limit)} task; có thể còn task chưa hiện. Hãy tăng giới hạn hoặc thu hẹp bộ lọc.
        </p>
      ) : null}
    </>
  );
}
