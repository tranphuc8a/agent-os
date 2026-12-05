import { Button } from "antd";
import type { Dependency, TaskView } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { DependencyBadge, TaskStatusBadge } from "./TaskBadges.js";
import { dependencyForest, titleLookup, type TreeNode } from "./tasksView.js";

export const NO_DEPENDENCIES_TEXT = "Project này chưa có dependency nào giữa các task.";
export const MAP_NOTE =
  "Task thụt vào chỉ chạy được khi task ngay phía trên nó (nhãn “chờ”) đã hoàn tất. Một task có nhiều tiên quyết chỉ được mở rộng một lần, các lần sau ghi “đã hiện ở trên”.";

type NodeProps = {
  node: TreeNode;
  tasks: ReadonlyMap<string, TaskView>;
  titleOf: (taskId: string) => string;
  onOpen: (taskId: string) => void;
};

function MapNode({ node, tasks, titleOf, onOpen }: NodeProps) {
  const task = tasks.get(node.taskId);
  return (
    <li className="task-map__node">
      <div className="task-map__line">
        {node.dependency === undefined ? null : <span className="ui-muted">chờ ·</span>}
        <Button
          type="link"
          size="small"
          className="task-link"
          onClick={() => {
            onOpen(node.taskId);
          }}
        >
          {titleOf(node.taskId)}
        </Button>
        {task === undefined ? null : <TaskStatusBadge lifecycle={task.lifecycle} />}
        {node.dependency === undefined ? null : <DependencyBadge lifecycle={node.dependency.lifecycle} />}
        {node.repeated ? <span className="ui-muted">(đã hiện ở trên)</span> : null}
      </div>
      {node.children.length === 0 ? null : (
        <ul className="task-map__list">
          {node.children.map((child) => (
            <MapNode key={`${child.taskId}-${child.dependency?.dependencyId ?? "root"}`} node={child} tasks={tasks} titleOf={titleOf} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </li>
  );
}

type Props = {
  tasks: readonly TaskView[];
  dependencies: readonly Dependency[];
  onOpen: (taskId: string) => void;
};

/** Indented-list view of the dependency DAG (the visual canvas comes later). */
export function DependencyMap({ tasks, dependencies, onOpen }: Props) {
  const forest = dependencyForest(tasks, dependencies);
  const index = new Map(tasks.map((task) => [task.taskId, task]));
  const titleOf = titleLookup(tasks);
  return (
    <SectionCard title="Bản đồ phụ thuộc">
      {forest.length === 0 ? (
        <EmptyState description={NO_DEPENDENCIES_TEXT} />
      ) : (
        <>
          <p className="ui-muted">{MAP_NOTE}</p>
          <ul className="task-map__list task-map__list--root">
            {forest.map((node) => (
              <MapNode key={node.taskId} node={node} tasks={index} titleOf={titleOf} onOpen={onOpen} />
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
}
