import { useCallback, useEffect, useRef, useState } from "react";
import { AGENT_ERROR_CODES, type AgentConfig, type AgentSnapshot, type Project } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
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
import { DeleteDialog } from "./DeleteDialog.js";
import { LifecycleBadge } from "./LifecycleBadge.js";
import { SnapshotList } from "./SnapshotList.js";
import { useFocusRequest } from "./useFocusRequest.js";
import "./agents.css";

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
    <div className="agent-actions">
      <div className="btn-row">
        {agent.lifecycle === "active" ? (
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={onDisable}>Tắt</button>
        ) : (
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={onEnable}>Bật</button>
        )}
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={onCopy}>Sao chép</button>
        <button type="button" id={DELETE_BUTTON_ID} className="btn btn--danger" disabled={busy} onClick={onDelete}>
          Xóa…
        </button>
      </div>
      {dirty ? (
        <p className="muted">Có thay đổi chưa lưu: các nút trên thao tác trên bản đã lưu, không gồm thay đổi trong form.</p>
      ) : null}
    </div>
  );
}

export function AgentReadOnly({ agent, projectLabel }: { agent: AgentConfig; projectLabel: string }) {
  return (
    <dl className="agent-facts">
      <dt>Tên</dt>
      <dd>{agent.name}</dd>
      <dt>Mô tả vai trò</dt>
      <dd>{agent.roleDescription === "" ? NOT_SET_TEXT : agent.roleDescription}</dd>
      <dt>Chỉ dẫn</dt>
      <dd><pre className="agent-pre">{agent.instructions === "" ? NOT_SET_TEXT : agent.instructions}</pre></dd>
      <dt>Runtime</dt>
      <dd><code>{agent.runtimeId}</code></dd>
      <dt>Model</dt>
      <dd>{agent.model ?? NOT_SET_TEXT}</dd>
      <dt>Định dạng đầu ra</dt>
      <dd>{agent.limits?.outputFormat ?? NOT_SET_TEXT}</dd>
      <dt>Project mặc định</dt>
      <dd>{agent.defaultProjectId === undefined ? NOT_SET_TEXT : projectLabel}</dd>
    </dl>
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
    return <p className="muted" role="status">Đang tải agent…</p>;
  }
  if (load.status === "error" && latest === null) {
    return (
      <div>
        <p className="result result--error" role="alert">{load.error.message}</p>
        <button type="button" className="btn btn--secondary" onClick={reloadForced}>Thử tải lại</button>
      </div>
    );
  }
  if (latest === null || base === null || values === null) return null;

  const dirty = isDirty(base, values);
  const stale = latest.updatedAt !== base.updatedAt;
  const options = projectOptions(projects, base.defaultProjectId ?? "");
  const projectLabel =
    options.find((option) => option.projectId === latest.defaultProjectId)?.label ??
    (latest.defaultProjectId === undefined ? "" : `Mã ${shortId(latest.defaultProjectId)}`);

  return (
    <section className="card agent-detail" aria-labelledby={DETAIL_HEADING_ID}>
      <h2 id={DETAIL_HEADING_ID} tabIndex={-1}>Chi tiết agent «{latest.name}»</h2>
      <p>
        <LifecycleBadge lifecycle={latest.lifecycle} />
      </p>
      <p className="muted">
        Mã <code>{shortId(latest.agentId)}</code> · tạo <time dateTime={latest.createdAt}>{formatDateTime(latest.createdAt)}</time>
        {" · "}cập nhật <time dateTime={latest.updatedAt}>{formatDateTime(latest.updatedAt)}</time>
      </p>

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
        <div className="notice" role="alert">
          <p>{conflict ? "Lưu bị từ chối vì agent đã đổi ở nơi khác. Chưa có gì được lưu." : STALE_TEXT}</p>
          <button type="button" className="btn btn--secondary" onClick={reloadForced}>
            Tải lại agent (bỏ thay đổi chưa lưu)
          </button>
        </div>
      ) : null}

      {latest.lifecycle === "deleted" ? (
        <>
          <p className="notice">{DELETED_TEXT}</p>
          {message === null ? null : <p className="result result--ok" role="status">{message.text}</p>}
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

      {latest.lifecycle === "deleted" ? null : <CompatibilityPanel key={`${latest.agentId}-${latest.updatedAt}`} api={api} agent={latest} />}

      <section className="card" aria-labelledby="agent-snapshots-heading">
        <h3 id="agent-snapshots-heading">Snapshot bất biến</h3>
        <p className="muted">Chỉ đọc. Mỗi snapshot là bản cấu hình đã dùng khi một session hoặc run bắt đầu; sửa agent không đổi snapshot.</p>
        {snapshots.status === "loading" ? <p className="muted" role="status">Đang tải snapshot…</p> : null}
        {snapshots.status === "error" ? <p className="result result--error" role="alert">{snapshots.message}</p> : null}
        {snapshots.status === "ready" ? <SnapshotList snapshots={snapshots.items} /> : null}
      </section>

      {deleting ? (
        <DeleteDialog
          agent={latest}
          busy={busy}
          error={deleteError}
          onConfirm={() => { void confirmDelete(); }}
          onCancel={closeDelete}
        />
      ) : null}
    </section>
  );
}
