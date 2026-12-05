import { Descriptions, Flex, Typography, type TableProps } from "antd";
import type { AgentSnapshot } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { StatusTag } from "../../ui/StatusTag.js";
import { EVIDENCE_STATUS_LABELS, formatDateTime, shortId } from "./agentsView.js";
import { NOT_SET_TEXT } from "./AgentList.js";

export const NO_SNAPSHOTS_TEXT =
  "Agent này chưa có snapshot nào. Snapshot được tạo khi một session hoặc run bắt đầu dùng agent.";

const SNAPSHOT_STATE_LABELS: Record<AgentSnapshot["lifecycle"], string> = {
  created: "Mới tạo",
  immutable: "Bất biến",
};

export const describeSnapshotCount = (count: number): string =>
  `${String(count)} snapshot chỉ đọc của agent; chỉnh sửa agent không thay đổi snapshot`;

const evidenceText = (snapshot: AgentSnapshot): string =>
  snapshot.runtimeEvidence.length === 0
    ? "Không có bằng chứng"
    : snapshot.runtimeEvidence
        .map((evidence) => `${EVIDENCE_STATUS_LABELS[evidence.status]} (${evidence.source})`)
        .join("; ");

const stateTag = (snapshot: AgentSnapshot) => (
  <StatusTag label={SNAPSHOT_STATE_LABELS[snapshot.lifecycle]} tone={snapshot.lifecycle === "immutable" ? "success" : "neutral"} />
);

const modelText = (snapshot: AgentSnapshot) => (snapshot.model === undefined ? NOT_SET_TEXT : <code>{snapshot.model}</code>);

function SnapshotContent({ snapshot }: { snapshot: AgentSnapshot }) {
  return (
    <details className="agents-details">
      <summary>Xem cấu hình đã lưu</summary>
      <Descriptions
        size="small"
        bordered
        column={1}
        items={[
          { key: "name", label: "Tên", children: snapshot.name },
          { key: "role", label: "Vai trò", children: snapshot.roleDescription === "" ? NOT_SET_TEXT : snapshot.roleDescription },
          {
            key: "instructions",
            label: "Chỉ dẫn",
            children: <pre className="agents-pre">{snapshot.instructions === "" ? NOT_SET_TEXT : snapshot.instructions}</pre>,
          },
        ]}
      />
    </details>
  );
}

export const SNAPSHOT_COLUMNS: NonNullable<TableProps<AgentSnapshot>["columns"]> = [
  { key: "id", title: "Mã", rowScope: "row", render: (_value, snapshot) => <code>{shortId(snapshot.snapshotId)}</code> },
  {
    key: "created",
    title: "Tạo lúc",
    render: (_value, snapshot) => <time dateTime={snapshot.createdAt}>{formatDateTime(snapshot.createdAt)}</time>,
  },
  { key: "state", title: "Trạng thái", render: (_value, snapshot) => stateTag(snapshot) },
  {
    key: "runtime",
    title: "Runtime / model",
    responsive: ["lg"],
    render: (_value, snapshot) => (
      <>
        <code>{snapshot.runtimeId}</code> / {modelText(snapshot)}
      </>
    ),
  },
  { key: "evidence", title: "Bằng chứng runtime", responsive: ["lg"], render: (_value, snapshot) => evidenceText(snapshot) },
  { key: "content", title: "Nội dung", render: (_value, snapshot) => <SnapshotContent snapshot={snapshot} /> },
];

export function SnapshotCard({ snapshot }: { snapshot: AgentSnapshot }) {
  return (
    <Flex vertical gap={6}>
      <Flex wrap gap={8} align="center">
        <code>{shortId(snapshot.snapshotId)}</code>
        {stateTag(snapshot)}
      </Flex>
      <Typography.Text type="secondary">
        Tạo lúc <time dateTime={snapshot.createdAt}>{formatDateTime(snapshot.createdAt)}</time>
      </Typography.Text>
      <Typography.Text>
        Runtime / model: <code>{snapshot.runtimeId}</code> / {modelText(snapshot)}
      </Typography.Text>
      <Typography.Text>Bằng chứng runtime: {evidenceText(snapshot)}</Typography.Text>
      <SnapshotContent snapshot={snapshot} />
    </Flex>
  );
}

export function SnapshotList({ snapshots }: { snapshots: readonly AgentSnapshot[] }) {
  if (snapshots.length === 0) return <EmptyState description={NO_SNAPSHOTS_TEXT} />;
  return (
    <ResponsiveTable
      label={describeSnapshotCount(snapshots.length)}
      rows={snapshots}
      rowKey={(snapshot) => snapshot.snapshotId}
      columns={SNAPSHOT_COLUMNS}
      renderCard={(snapshot) => <SnapshotCard snapshot={snapshot} />}
    />
  );
}
