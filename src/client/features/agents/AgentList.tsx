import { EyeOutlined } from "@ant-design/icons";
import { Button, Flex, Typography, type TableProps } from "antd";
import type { AgentConfig } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { LifecycleBadge } from "./LifecycleBadge.js";

export const EMPTY_LIST_TEXT = "Chưa có agent nào khớp bộ lọc. Hãy tạo agent mới hoặc đổi từ khóa và bộ lọc.";
export const NOT_SET_TEXT = "Chưa đặt";

type Props = {
  agents: readonly AgentConfig[];
  selectedId: string | null;
  onSelect: (agentId: string) => void;
};

const roleText = (agent: AgentConfig): string => (agent.roleDescription === "" ? NOT_SET_TEXT : agent.roleDescription);
const modelNode = (agent: AgentConfig) => (agent.model === undefined ? NOT_SET_TEXT : <code>{agent.model}</code>);

export function describeAgentCount(count: number): string {
  return `${String(count)} agent, sắp xếp theo tên`;
}

function SelectButton({ agent, selected, onSelect }: { agent: AgentConfig; selected: boolean; onSelect: Props["onSelect"] }) {
  const deleted = agent.lifecycle === "deleted";
  return (
    <Button
      size="small"
      icon={<EyeOutlined aria-hidden />}
      aria-label={`${deleted ? "Xem" : "Xem và sửa"} agent ${agent.name}`}
      aria-pressed={selected}
      onClick={() => {
        onSelect(agent.agentId);
      }}
    >
      {deleted ? "Xem" : "Xem / sửa"}
    </Button>
  );
}

/** Table layout (>= md): essential columns always, role and model from lg up. */
export function buildAgentColumns(selectedId: string | null, onSelect: Props["onSelect"]): NonNullable<TableProps<AgentConfig>["columns"]> {
  return [
    {
      key: "name",
      title: "Tên",
      rowScope: "row",
      render: (_value, agent) => (
        <span className="agents-name">
          {agent.name}
          {agent.agentId === selectedId ? <span className="ui-muted"> (đang xem)</span> : null}
        </span>
      ),
    },
    { key: "role", title: "Vai trò", responsive: ["lg"], render: (_value, agent) => <span className="agents-role">{roleText(agent)}</span> },
    { key: "runtime", title: "Runtime", render: (_value, agent) => <code>{agent.runtimeId}</code> },
    { key: "model", title: "Model", responsive: ["lg"], render: (_value, agent) => modelNode(agent) },
    { key: "lifecycle", title: "Vòng đời", render: (_value, agent) => <LifecycleBadge lifecycle={agent.lifecycle} /> },
    {
      key: "actions",
      title: "Thao tác",
      render: (_value, agent) => <SelectButton agent={agent} selected={agent.agentId === selectedId} onSelect={onSelect} />,
    },
  ];
}

/** Narrow layout (< md): the same facts as the table, one card per agent. */
export function AgentCard({ agent, selected, onSelect }: { agent: AgentConfig; selected: boolean; onSelect: Props["onSelect"] }) {
  return (
    <Flex vertical gap={6}>
      <Typography.Text strong className="agents-name">
        {agent.name}
        {selected ? <span className="ui-muted"> (đang xem)</span> : null}
      </Typography.Text>
      <Flex wrap gap={8} align="center">
        <LifecycleBadge lifecycle={agent.lifecycle} />
        <span>
          Runtime: <code>{agent.runtimeId}</code>
        </span>
      </Flex>
      <Typography.Text type="secondary" className="agents-role">
        Vai trò: {roleText(agent)}
      </Typography.Text>
      <Typography.Text type="secondary">Model: {modelNode(agent)}</Typography.Text>
      <div>
        <SelectButton agent={agent} selected={selected} onSelect={onSelect} />
      </div>
    </Flex>
  );
}

export function AgentList({ agents, selectedId, onSelect }: Props) {
  if (agents.length === 0) return <EmptyState description={EMPTY_LIST_TEXT} />;
  return (
    <Flex vertical gap={12}>
      <Typography.Text type="secondary">{describeAgentCount(agents.length)}</Typography.Text>
      <ResponsiveTable
        label="Danh sách agent"
        rows={agents}
        rowKey={(agent) => agent.agentId}
        columns={buildAgentColumns(selectedId, onSelect)}
        renderCard={(agent) => <AgentCard agent={agent} selected={agent.agentId === selectedId} onSelect={onSelect} />}
      />
    </Flex>
  );
}
