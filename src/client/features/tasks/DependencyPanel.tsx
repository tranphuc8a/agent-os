import { useState, type FormEvent } from "react";
import {
  type Dependency,
  type TaskDetail,
  type TaskView,
} from "../../../shared/contracts/index.js";
import type { TasksApi } from "./tasksApi.js";
import { DependencyBadge, TaskStatusBadge } from "./TaskBadges.js";
import { dependencyFailureText, dependencyReason, isTerminalTask, titleLookup } from "./tasksView.js";
import "./tasks.css";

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
    <div>
      <h4>{title}</h4>
      {items.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="task-deps">
          {items.map((dependency) => {
            const otherId = side === "predecessor" ? dependency.predecessorTaskId : dependency.successorTaskId;
            return (
              <li key={dependency.dependencyId} className="task-deps__item">
                <p>
                  <button type="button" className="task-link" onClick={() => { onOpen(otherId); }}>
                    {side === "predecessor" ? dependency.predecessorTitle : titleOf(otherId)}
                  </button>{" "}
                  {side === "predecessor" ? <TaskStatusBadge lifecycle={dependency.predecessorLifecycle} /> : null}{" "}
                  <DependencyBadge lifecycle={dependency.lifecycle} />
                </p>
                {side === "predecessor" ? <p className="muted">{dependencyReason(dependency)}</p> : null}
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

type Message = { tone: "ok" | "error" | "notice"; text: string };

export function DependencyPanel({ api, detail, projectTasks, projectDependencies, graphLoaded, onDetail, onOpen }: Props) {
  const { task, prerequisites, dependents } = detail;
  const [predecessorId, setPredecessorId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const titleOf = titleLookup([...projectTasks, task]);
  const existing = new Set(prerequisites.map((dependency) => dependency.predecessorTaskId));
  const candidates = projectTasks.filter((candidate) => candidate.taskId !== task.taskId && !existing.has(candidate.taskId));
  const terminal = isTerminalTask(task.lifecycle);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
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
          ? { tone: "notice", text: `Đã thêm dependency. ${ACTIVE_UNCHANGED_TEXT}` }
          : { tone: "ok", text: "Đã thêm dependency." },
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
    <section className="card" aria-labelledby="task-deps-heading">
      <h3 id="task-deps-heading">Phụ thuộc (dependency)</h3>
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
        <form className="task-dep-form" onSubmit={(event) => { void submit(event); }} noValidate aria-busy={busy}>
          <div className="form-field">
            <label htmlFor="task-dep-predecessor">Thêm điều kiện tiên quyết</label>
            <select
              id="task-dep-predecessor"
              value={predecessorId}
              disabled={busy}
              aria-describedby="task-dep-message"
              onChange={(event) => { setPredecessorId(event.target.value); }}
            >
              <option value="">(Chọn task phải xong trước)</option>
              {candidates.map((candidate) => (
                <option key={candidate.taskId} value={candidate.taskId}>{candidate.title}</option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn btn--secondary" disabled={busy}>
            {busy ? "Đang thêm…" : "Thêm dependency"}
          </button>
        </form>
      )}
      <p
        id="task-dep-message"
        className={
          message === null
            ? "visually-hidden"
            : message.tone === "ok"
              ? "result result--ok"
              : message.tone === "notice"
                ? "notice"
                : "result result--error"
        }
        role={message?.tone === "error" ? "alert" : "status"}
      >
        {message?.text ?? ""}
      </p>
    </section>
  );
}
