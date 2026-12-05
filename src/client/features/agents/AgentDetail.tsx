import { CopyOutlined, DeleteOutlined, PauseCircleOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { Alert, Button, Descriptions, Flex, Space, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { AGENT_ERROR_CODES, type AgentConfig, type AgentSnapshot, type Project } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { useIsMd } from "../../ui/useMediaQuery.js";
import { LoadErrorAlert } from "../projects/LoadErrorAlert.js";
import type { AgentCommandOutcome, AgentsApi } from "./agentsApi.js";
import {
  buildUpdateInput,
  fieldOfErrorCode,
  formatDateTime,
  formFromAgent,
  FORM_FIELD_ORDER,
  isDirty,
  NO_CHANGES_TEXT,
  projectOptions,
  shortId,
  type AgentFormField,
  type AgentFormValues,
  type FieldErrors,
} from "./agentsView.js";
import { AgentForm, fieldId, FORM_MESSAGE_ID, type FormMessage } from "./AgentForm.js";
import { NOT_SET_TEXT } from "./AgentList.js";
import { CompatibilityPanel } from "./CompatibilityPanel.js";
import { FocusableSection } from "./FocusableSection.js";
import { DeleteDialog } from "./DeleteDialog.js";
import { LifecycleBadge } from "./LifecycleBadge.js";
import { SnapshotList } from "./SnapshotList.js";
import { useFocusRequest } from "./useFocusRequest.js";

export const DETAIL_HEADING_ID = "agent-detail-heading";
export const DELETE_BUTTON_ID = "agent-delete-button";
export const STALE_TEXT =
  "Agent đã được thay đổi ở nơi khác trong lúc bạn sửa. Thay đổi chưa lưu của bạn vẫn còn trong form; lưu lúc này sẽ bị từ chối. Hãy tải lại agent để lấy bản mới.";
export const DELETED_TEXT =
  "Agent đã xóa chỉ để xem. Snapshot và lịch sử vẫn được giữ; không thể sửa, bật, sao chép hay xóa lại.";

type ActionProps = {
  agent: AgentConfig;
  busy: boolean;
  dirty: boolean;
  onEnable: () => void;
  onDisable: () => void;
  onCopy: () => void;
  onDelete: () => void;
};

/** Lifecycle buttons; offered affordances only, the backend decides what is valid. Deleted: none. */
export function AgentActions({ agent, busy, dirty, onEnable, onDisable, onCopy, onDelete }: ActionProps) {
  if (agent.lifecycle === "deleted") return null;
  return (
    <Flex vertical gap={8}>
      <Flex wrap justify="space-between" gap={12}>
        <Space wrap>
          {agent.lifecycle === "active" ? (
            <Button icon={<PauseCircleOutlined aria-hidden />} disabled={busy} onClick={onDisable}>Tắt</Button>
          ) : (
            <Button type="primary" icon={<PlayCircleOutlined aria-hidden />} disabled={busy} onClick={onEnable}>Bật</Button>
          )}
          <Button icon={<CopyOutlined aria-hidden />} disabled={busy} onClick={onCopy}>Sao chép</Button>
        </Space>
        <Button id={DELETE_BUTTON_ID} danger icon={<DeleteOutlined aria-hidden />} aria-haspopup="dialog" disabled={busy} onClick={onDelete}>
          Xóa…
        </Button>
      </Flex>
      {dirty ? (
        <Typography.Text type="secondary">
          Có thay đổi chưa lưu: các nút trên thao tác trên bản đã lưu, không gồm thay đổi trong form.
        </Typography.Text>
      ) : null}
    </Flex>
  );
}

export function AgentReadOnly({ agent, projectLabel }: { agent: AgentConfig; projectLabel: string }) {
  const wide = useIsMd();
  return (
    <Descriptions
      size="small"
      bordered
      column={1}
      layout={wide ? "horizontal" : "vertical"}
      items={[
        { key: "name", label: "Tên", children: agent.name },
        { key: "role", label: "Mô tả vai trò", children: agent.roleDescription === "" ? NOT_SET_TEXT : agent.roleDescription },
        {
          key: "instructions",
          label: "Chỉ dẫn",
          children: <pre className="agents-pre">{agent.instructions === "" ? NOT_SET_TEXT : agent.instructions}</pre>,
        },
        { key: "runtime", label: "Runtime", children: <code>{agent.runtimeId}</code> },
        { key: "model", label: "Model", children: agent.model ?? NOT_SET_TEXT },
        { key: "output", label: "Định dạng đầu ra", children: agent.limits?.outputFormat ?? NOT_SET_TEXT },
        {
          key: "project",
          label: "Project mặc định",
          children: agent.defaultProjectId === undefined ? NOT_SET_TEXT : projectLabel,
        },
      ]}
    />
  );
}

type Props = {
  api: AgentsApi;
  agentId: string;
  refreshKey: number;
  projects: readonly Project[];
  projectsNote?: string | undefined;
  onChanged: () => void;
  onCopied: (copy: AgentConfig) => void;
};

type LoadState = { status: "loading" } | { status: "ready" } | { status: "error"; error: ApiClientError };
type SnapshotsState =
  | { status: "loading" }
  | { status: "ready"; items: readonly AgentSnapshot[] }
  | { status: "error"; message: string };

function firstErrorField(errors: FieldErrors): AgentFormField | undefined {
  return FORM_FIELD_ORDER.find((field) => errors[field] !== undefined);
}

export function AgentDetail({ api, agentId, refreshKey, projects, projectsNote, onChanged, onCopied }: Props) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [latest, setLatest] = useState<AgentConfig | null>(null);
  const [base, setBase] = useState<AgentConfig | null>(null);
  const [values, setValues] = useState<AgentFormValues | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotsState>({ status: "loading" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<FormMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [reload, setReload] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const baseRef = useRef<AgentConfig | null>(null);
  const valuesRef = useRef<AgentFormValues | null>(null);
  const forceRef = useRef(false);
  const requestFocus = useFocusRequest();

  const adopt = useCallback((agent: AgentConfig, force: boolean) => {
    setLatest(agent);
    const currentBase = baseRef.current;
    const currentValues = valuesRef.current;
    if (force || currentBase === null || currentValues === null || !isDirty(currentBase, currentValues)) {
      const next = formFromAgent(agent);
      baseRef.current = agent;
      valuesRef.current = next;
      setBase(agent);
      setValues(next);
      setConflict(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([api.getAgent(agentId, controller.signal), api.listSnapshots(agentId, controller.signal)]).then(
      ([agentResult, snapshotResult]) => {
        if (controller.signal.aborted) return;
        if (!agentResult.ok) {
          setLoad({ status: "error", error: agentResult.error });
          return;
        }
        adopt(agentResult.data, forceRef.current);
        forceRef.current = false;
        setLoad({ status: "ready" });
        setSnapshots(
          snapshotResult.ok
            ? { status: "ready", items: snapshotResult.data }
            : { status: "error", message: snapshotResult.error.message },
        );
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, agentId, refreshKey, reload, adopt]);

  function reloadForced(): void {
    forceRef.current = true;
    setErrors({});
    setMessage(null);
    setReload((count) => count + 1);
  }

  function failWith(error: ApiClientError): void {
    const field = fieldOfErrorCode(error.code);
    if (error.code === AGENT_ERROR_CODES.updateConflict) setConflict(true);
    if (field !== undefined) {
      setErrors({ [field]: error.message });
      setMessage({ tone: "error", text: "Chưa thực hiện được: hãy sửa trường được đánh dấu rồi thử lại." });
      requestFocus(fieldId(field));
      return;
    }
    const unknownOutcome =
      error.kind === "network" ? " Kết quả chưa xác định; hãy tải lại agent để kiểm tra trước khi thử lại." : "";
    setMessage({ tone: "error", text: `${error.message}${unknownOutcome}` });
    requestFocus(FORM_MESSAGE_ID);
  }

  async function apply(action: () => Promise<AgentCommandOutcome>, success: string): Promise<AgentConfig | null> {
    setBusy(true);
    setMessage(null);
    setErrors({});
    const outcome = await action();
    setBusy(false);
    if (!outcome.result.ok) {
      failWith(outcome.result.error);
      return null;
    }
    setMessage({ tone: "ok", text: success });
    onChanged();
    return outcome.result.data;
  }

  async function save(): Promise<void> {
    if (base === null || values === null) return;
    const built = buildUpdateInput(base, values);
    if (!built.ok) {
      if (built.unchanged === true) {
        setErrors({});
        setMessage({ tone: "info", text: NO_CHANGES_TEXT });
        requestFocus(FORM_MESSAGE_ID);
        return;
      }
      setErrors(built.errors);
      setMessage({ tone: "error", text: "Dữ liệu chưa hợp lệ: hãy sửa các trường được đánh dấu." });
      const first = firstErrorField(built.errors);
      requestFocus(first === undefined ? FORM_MESSAGE_ID : fieldId(first));
      return;
    }
    const saved = await apply(() => api.updateAgent(built.value), "Đã lưu thay đổi.");
    if (saved !== null) {
      adopt(saved, true);
      requestFocus(FORM_MESSAGE_ID);
    }
  }

  async function changeLifecycle(kind: "enable" | "disable"): Promise<void> {
    const saved = await apply(
      () => (kind === "enable" ? api.enableAgent(agentId) : api.disableAgent(agentId)),
      kind === "enable" ? "Đã bật agent." : "Đã tắt agent.",
    );
    if (saved !== null) {
      adopt(saved, false);
      requestFocus(FORM_MESSAGE_ID);
    }
  }

  async function copy(): Promise<void> {
    const copied = await apply(() => api.copyAgent({ agentId }), "Đã sao chép agent.");
    if (copied !== null) onCopied(copied);
  }

  function closeDelete(): void {
    setDeleting(false);
    setDeleteError(null);
    requestFocus(DELETE_BUTTON_ID);
  }

  async function confirmDelete(): Promise<void> {
    if (latest === null) return;
    setBusy(true);
    setDeleteError(null);
    const outcome = await api.deleteAgent({ agentId, ...(latest.lifecycle === "active" ? { confirm: true } : {}) });
    setBusy(false);
    if (!outcome.result.ok) {
      setDeleteError(outcome.result.error.message);
      return;
    }
    setDeleting(false);
    adopt(outcome.result.data, true);
    setMessage({ tone: "ok", text: "Đã xóa agent (xóa mềm). Snapshot và lịch sử vẫn được giữ." });
    onChanged();
    requestFocus(DETAIL_HEADING_ID);
  }

  if (load.status === "loading" && latest === null) {
    return <LoadingBlock label="Đang tải agent…" />;
  }
  if (load.status === "error" && latest === null) {
    return <LoadErrorAlert message={load.error.message} onRetry={reloadForced} retryLabel="Thử tải lại" />;
  }
  if (latest === null || base === null || values === null) return null;

  const dirty = isDirty(base, values);
  const stale = latest.updatedAt !== base.updatedAt;
  const options = projectOptions(projects, base.defaultProjectId ?? "");
  const projectLabel =
    options.find((option) => option.projectId === latest.defaultProjectId)?.label ??
    (latest.defaultProjectId === undefined ? "" : `Mã ${shortId(latest.defaultProjectId)}`);

  return (
    <Flex vertical gap={16}>
      <FocusableSection id={DETAIL_HEADING_ID} title={`Chi tiết agent «${latest.name}»`}>
        <Flex vertical gap={16}>
          <Flex wrap align="center" gap="4px 12px">
            <LifecycleBadge lifecycle={latest.lifecycle} />
            <Typography.Text type="secondary">
              Mã <code>{shortId(latest.agentId)}</code> · tạo <time dateTime={latest.createdAt}>{formatDateTime(latest.createdAt)}</time>
              {" · "}cập nhật <time dateTime={latest.updatedAt}>{formatDateTime(latest.updatedAt)}</time>
            </Typography.Text>
          </Flex>

          <AgentActions
            agent={latest}
            busy={busy}
            dirty={dirty}
            onEnable={() => { void changeLifecycle("enable"); }}
            onDisable={() => { void changeLifecycle("disable"); }}
            onCopy={() => { void copy(); }}
            onDelete={() => { setDeleteError(null); setDeleting(true); }}
          />

          {stale || conflict ? (
            <Alert
              type="warning"
              showIcon
              role="alert"
              title={conflict ? "Lưu bị từ chối vì agent đã đổi ở nơi khác. Chưa có gì được lưu." : STALE_TEXT}
              description={<Button onClick={reloadForced}>Tải lại agent (bỏ thay đổi chưa lưu)</Button>}
            />
          ) : null}

          {latest.lifecycle === "deleted" ? (
            <>
              <Alert type="info" showIcon title={DELETED_TEXT} />
              {message === null ? null : <Alert type="success" showIcon role="status" title={message.text} />}
              <AgentReadOnly agent={latest} projectLabel={projectLabel} />
            </>
          ) : (
            <AgentForm
              mode="edit"
              values={values}
              errors={errors}
              projects={options}
              projectsNote={projectsNote}
              busy={busy}
              message={message}
              submitLabel="Lưu thay đổi"
              onChange={(field, value) => {
                const next = { ...values, [field]: value };
                valuesRef.current = next;
                setValues(next);
              }}
              onSubmit={() => { void save(); }}
            />
          )}
        </Flex>
      </FocusableSection>

      {latest.lifecycle === "deleted" ? null : <CompatibilityPanel key={`${latest.agentId}-${latest.updatedAt}`} api={api} agent={latest} />}

      <SectionCard title="Snapshot bất biến">
        <Flex vertical gap={12}>
          <Typography.Text type="secondary">
            Chỉ đọc. Mỗi snapshot là bản cấu hình đã dùng khi một session hoặc run bắt đầu; sửa agent không đổi snapshot.
          </Typography.Text>
          {snapshots.status === "loading" ? <LoadingBlock label="Đang tải snapshot…" rows={2} /> : null}
          {snapshots.status === "error" ? <Alert type="error" showIcon role="alert" title={snapshots.message} /> : null}
          {snapshots.status === "ready" ? <SnapshotList snapshots={snapshots.items} /> : null}
        </Flex>
      </SectionCard>

      {deleting ? (
        <DeleteDialog
          agent={latest}
          busy={busy}
          error={deleteError}
          onConfirm={() => { void confirmDelete(); }}
          onCancel={closeDelete}
        />
      ) : null}
    </Flex>
  );
}
