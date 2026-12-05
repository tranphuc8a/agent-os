import type { AgentConfig } from "../../../shared/contracts/index.js";
import { LifecycleBadge } from "./LifecycleBadge.js";
import "./agents.css";

export const EMPTY_LIST_TEXT = "Chưa có agent nào khớp bộ lọc. Hãy tạo agent mới hoặc đổi từ khóa và bộ lọc.";
export const NOT_SET_TEXT = "Chưa đặt";

type Props = {
  agents: readonly AgentConfig[];
  selectedId: string | null;
  onSelect: (agentId: string) => void;
};

export function AgentList({ agents, selectedId, onSelect }: Props) {
  if (agents.length === 0) return <p className="muted">{EMPTY_LIST_TEXT}</p>;
  return (
    <div className="table-wrap">
      <table className="agent-table">
        <caption className="visually-hidden">
          {String(agents.length)} agent, sắp xếp theo tên
        </caption>
        <thead>
          <tr>
            <th scope="col">Tên</th>
            <th scope="col">Vai trò</th>
            <th scope="col">Runtime</th>
            <th scope="col">Model</th>
            <th scope="col">Vòng đời</th>
            <th scope="col">Thao tác</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((agent) => {
            const selected = agent.agentId === selectedId;
            return (
              <tr key={agent.agentId} className={selected ? "agent-table__row--selected" : undefined}>
                <th scope="row" className="agent-table__name">
                  {agent.name}
                  {selected ? <span className="muted"> (đang xem)</span> : null}
                </th>
                <td className="agent-table__role">{agent.roleDescription === "" ? NOT_SET_TEXT : agent.roleDescription}</td>
                <td><code>{agent.runtimeId}</code></td>
                <td>{agent.model === undefined ? NOT_SET_TEXT : <code>{agent.model}</code>}</td>
                <td><LifecycleBadge lifecycle={agent.lifecycle} /></td>
                <td>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    aria-label={`${agent.lifecycle === "deleted" ? "Xem" : "Xem và sửa"} agent ${agent.name}`}
                    aria-pressed={selected}
                    onClick={() => { onSelect(agent.agentId); }}
                  >
                    {agent.lifecycle === "deleted" ? "Xem" : "Xem / sửa"}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
