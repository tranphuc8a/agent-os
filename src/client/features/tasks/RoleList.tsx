import type { RoleGroup } from "./tasksView.js";
import "./tasks.css";

export const NO_AGENT_TEXT = "Chưa có";

/** Owner, contributors and reviewers as three labelled lines (TK-005); an unknown agent shows its id. */
export function RoleList({ groups }: { groups: readonly RoleGroup[] }) {
  return (
    <ul className="task-roles">
      {groups.map((group) => (
        <li key={group.role} className={`task-roles__item task-roles__item--${group.role}`}>
          <span className="task-roles__label">{group.label}:</span>{" "}
          {group.agents.length === 0 ? (
            <span className="muted">{NO_AGENT_TEXT}</span>
          ) : (
            group.agents.map((agent, index) => (
              <span key={agent.id}>
                {index === 0 ? "" : ", "}
                {agent.known ? agent.label : <span className="task-roles__missing">{agent.label}</span>}
              </span>
            ))
          )}
        </li>
      ))}
    </ul>
  );
}
