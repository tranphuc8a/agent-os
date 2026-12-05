import { Button, Form, Select } from "antd";
import { useState } from "react";
import type { Dependency, TaskDetail, TaskView } from "../../../shared/contracts/index.js";
import { LiveMessage, type LiveTone } from "../../ui/LiveMessage.js";
import type { TasksApi } from "./tasksApi.js";
import { DependencyBadge, TaskStatusBadge } from "./TaskBadges.js";
import { SubSection } from "./TaskSections.js";
import {
  dependencyCandidates,
  dependencyFailureText,
  dependencyReason,
  isTerminalTask,
  titleLookup,
} from "./tasksView.js";

export const NO_PREREQUISITES_TEXT = "Task này không phụ thuộc task nào khác.";
export const NO_DEPENDENTS_TEXT = "Chưa có task nào chờ task này.";
export const ACTIVE_UNCHANGED_TEXT =
  "Task đang chạy hoặc đang chờ nên tiến trình hiện tại được giữ nguyên, không bị đổi âm thầm. Dependency mới chỉ chặn việc điều phối lần sau.";

type ListProps = {
  title: string;
  empty: string;
  items: readonly Dependency[];
  side: "predecessor" | "successor";
  titleOf: (taskId: string) => string;
  onOpen: (taskId: string) => void;
};

export function DependencyItems({ title, empty, items, side, titleOf, onOpen }: ListProps) {
  return (
    <div className="task-deps-group">
      <h4 className="task-deps-group__title">{title}</h4>
      {items.length === 0 ? (
        <p className="ui-muted">{empty}</p>
      ) : (
        <ul className="ui-plain-list">
          {items.map((dependency) => {
            const otherId = side === "predecessor" ? dependency.predecessorTaskId : dependency.successorTaskId;
            return (
              <li key={dependency.dependencyId} className="task-deps__item">
                <div className="task-map__line">
                  <Button
                    type="link"
                    size="small"
                    className="task-link"
                    onClick={() => {
                      onOpen(otherId);
                    }}
                  >
                    {side === "predecessor" ? dependency.predecessorTitle : titleOf(otherId)}
                  </Button>
                  {side === "predecessor" ? <TaskStatusBadge lifecycle={dependency.predecessorLifecycle} /> : null}
                  <DependencyBadge lifecycle={dependency.lifecycle} />
                </div>
                {side === "predecessor" ? <p className="ui-muted task-deps__reason">{dependencyReason(dependency)}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type Props = {
  api: TasksApi;
  detail: TaskDetail;
  /** Every task of the project (unfiltered) and every dependency: candidates and the graph for cycle paths. */
  projectTasks: readonly TaskView[];
  projectDependencies: readonly Dependency[];
  graphLoaded: boolean;
  onDetail: (detail: TaskDetail) => void;
  onOpen: (taskId: string) => void;
};

type Message = { tone: LiveTone; text: string };

export function DependencyPanel({ api, detail, projectTasks, projectDependencies, graphLoaded, onDetail, onOpen }: Props) {
  const { task, prerequisites, dependents } = detail;
  const [predecessorId, setPredecessorId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const titleOf = titleLookup([...projectTasks, task]);
  const candidates = dependencyCandidates(projectTasks, task.taskId, prerequisites);
  const terminal = isTerminalTask(task.lifecycle);

  async function submit(): Promise<void> {
    if (busy) return;
    if (predecessorId === "") {
      setMessage({ tone: "error", text: "Hãy chọn task tiên quyết (task phải xong trước)." });
      return;
    }
    setBusy(true);
    setMessage(null);
    const outcome = await api.addDependency({ predecessorTaskId: predecessorId, successorTaskId: task.taskId });
    setBusy(false);
    if (outcome.result.ok) {
      setPredecessorId("");
      setMessage(
        outcome.result.data.activeTaskUnchanged
          ? { tone: "warning", text: `Đã thêm dependency. ${ACTIVE_UNCHANGED_TEXT}` }
          : { tone: "success", text: "Đã thêm dependency." },
      );
      onDetail(outcome.result.data.successor);
      return;
    }
    setMessage({
      tone: "error",
      text: dependencyFailureText(outcome.result.error, {
        edges: [...projectDependencies, ...prerequisites, ...dependents],
        graphLoaded,
        predecessorId,
        successorId: task.taskId,
        titleOf,
      }),
    });
  }

  return (
    <SubSection id="task-deps-heading" title="Phụ thuộc (dependency)">
      <DependencyItems
        title="Phải xong trước task này (tiên quyết)"
        empty={NO_PREREQUISITES_TEXT}
        items={prerequisites}
        side="predecessor"
        titleOf={titleOf}
        onOpen={onOpen}
      />
      <DependencyItems
        title="Đang chờ task này (phụ thuộc vào task này)"
        empty={NO_DEPENDENTS_TEXT}
        items={dependents}
        side="successor"
        titleOf={titleOf}
        onOpen={onOpen}
      />

      {terminal ? null : (
        <Form
          className="task-dep-form"
          layout="vertical"
          disabled={busy}
          aria-busy={busy}
          onFinish={() => {
            void submit();
          }}
        >
          <Form.Item label="Thêm điều kiện tiên quyết" htmlFor="task-dep-predecessor">
            <Select
              id="task-dep-predecessor"
              aria-describedby="task-dep-message"
              value={predecessorId === "" ? undefined : predecessorId}
              placeholder="(Chọn task phải xong trước)"
              showSearch={{ optionFilterProp: "label" }}
              options={candidates.map((candidate) => ({ value: candidate.taskId, label: candidate.title }))}
              onChange={(value: string) => {
                setPredecessorId(value);
              }}
            />
          </Form.Item>
          <Button htmlType="submit" loading={busy}>
            {busy ? "Đang thêm…" : "Thêm dependency"}
          </Button>
        </Form>
      )}
      <LiveMessage id="task-dep-message" tone={message?.tone ?? null} text={message?.text} />
    </SubSection>
  );
}
