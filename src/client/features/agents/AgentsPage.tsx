import { PlusOutlined, SearchOutlined } from "@ant-design/icons";
import { Alert, Button, Col, Flex, Form, Input, Row, Select, Space } from "antd";
import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import type { AgentConfig } from "../../../shared/contracts/index.js";
import type { ShellContext } from "../../app/AppLayout.js";
import type { ApiClientError } from "../../api/client.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { LoadErrorAlert } from "../projects/LoadErrorAlert.js";
import { MISSING_SESSION_TEXT } from "../session/sessionState.js";
import { agentsApi, type AgentsApi } from "./agentsApi.js";
import {
  buildCreateInput,
  EMPTY_FORM,
  fieldOfErrorCode,
  FORM_FIELD_ORDER,
  isLifecycleFilterValue,
  latestAgentEventSeq,
  latestProjectEventSeq,
  LIFECYCLE_FILTERS,
  projectOptions,
  toListFilter,
  type AgentFormField,
  type AgentFormValues,
  type FieldErrors,
  type LifecycleFilterValue,
} from "./agentsView.js";
import { AgentDetail } from "./AgentDetail.js";
import { AgentForm, fieldId, FORM_MESSAGE_ID, type FormMessage } from "./AgentForm.js";
import { AgentList } from "./AgentList.js";
import { FocusableSection } from "./FocusableSection.js";
import { useAgentList, useProjects, type ListState } from "./useAgentsData.js";
import { useFocusRequest } from "./useFocusRequest.js";
import "./agents.css";

export const LOADING_TEXT = "Đang tải danh sách agent…";
export const PROJECTS_UNAVAILABLE_TEXT =
  "Không tải được danh sách project nên chưa chọn được project mặc định; các trường khác vẫn dùng được.";

type Selection = { kind: "none" } | { kind: "create" } | { kind: "agent"; agentId: string };

/** Fixed guidance for a failed read; a missing session gets the launch instructions instead of a vague error. */
export function describeLoadError(error: ApiClientError): string {
  return error.kind === "session_required" ? MISSING_SESSION_TEXT : error.message;
}

export function ListBody({
  state,
  selectedId,
  onSelect,
  onRetry,
}: {
  state: ListState;
  selectedId: string | null;
  onSelect: (agentId: string) => void;
  onRetry: () => void;
}) {
  switch (state.status) {
    case "loading":
      return <LoadingBlock label={LOADING_TEXT} />;
    case "error":
      return (
        <LoadErrorAlert
          message={describeLoadError(state.error)}
          onRetry={state.error.kind === "session_required" ? undefined : onRetry}
          retryLabel="Thử tải lại"
        />
      );
    case "ready":
      return <AgentList agents={state.agents} selectedId={selectedId} onSelect={onSelect} />;
  }
}

type CreatePanelProps = {
  api: AgentsApi;
  projects: ReturnType<typeof projectOptions>;
  projectsNote: string | undefined;
  onCreated: (agent: AgentConfig) => void;
  onCancel: () => void;
};

function CreatePanel({ api, projects, projectsNote, onCreated, onCancel }: CreatePanelProps) {
  const [values, setValues] = useState<AgentFormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<FormMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const requestFocus = useFocusRequest();

  function fail(next: FieldErrors, text: string): void {
    setErrors(next);
    setMessage({ tone: "error", text });
    const first = FORM_FIELD_ORDER.find((field) => next[field] !== undefined);
    requestFocus(first === undefined ? FORM_MESSAGE_ID : fieldId(first));
  }

  async function submit(): Promise<void> {
    const built = buildCreateInput(values);
    if (!built.ok) {
      fail(built.errors, "Dữ liệu chưa hợp lệ: hãy sửa các trường được đánh dấu.");
      return;
    }
    setBusy(true);
    setMessage(null);
    setErrors({});
    const outcome = await api.createAgent(built.value);
    setBusy(false);
    if (outcome.result.ok) {
      onCreated(outcome.result.data);
      return;
    }
    const { error } = outcome.result;
    const field = fieldOfErrorCode(error.code);
    if (field !== undefined) {
      fail({ [field]: error.message }, "Chưa tạo được agent: hãy sửa trường được đánh dấu rồi thử lại.");
      return;
    }
    const unknownOutcome =
      error.kind === "network" ? " Kết quả chưa xác định; hãy kiểm tra danh sách agent trước khi tạo lại." : "";
    setMessage({ tone: "error", text: `${error.message}${unknownOutcome}` });
    requestFocus(FORM_MESSAGE_ID);
  }

  return (
    <FocusableSection id="agent-create-heading" title="Tạo agent mới">
      <AgentForm
        mode="create"
        values={values}
        errors={errors}
        projects={projects}
        projectsNote={projectsNote}
        busy={busy}
        message={message}
        submitLabel={values.lifecycle === "active" ? "Tạo và kích hoạt" : "Tạo bản nháp"}
        onChange={(field: AgentFormField, value: string) => {
          setValues({ ...values, [field]: value });
        }}
        onSubmit={() => { void submit(); }}
        onCancel={onCancel}
      />
    </FocusableSection>
  );
}

/** MOD-02 agent management page. The event stream is the shared one from AppLayout (no second EventSource). */
export function AgentsPage({ api = agentsApi }: { api?: AgentsApi }) {
  const { stream } = useOutletContext<ShellContext>();
  const [queryText, setQueryText] = useState("");
  const [applied, setApplied] = useState<{ q: string; lifecycle: LifecycleFilterValue }>({ q: "", lifecycle: "visible" });
  const [selection, setSelection] = useState<Selection>({ kind: "none" });
  const [reloadCount, setReloadCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const requestFocus = useFocusRequest();

  const agentSeq = latestAgentEventSeq(stream.events.events);
  const list = useAgentList(api, toListFilter(applied.q, applied.lifecycle), agentSeq, reloadCount);
  const projectsState = useProjects(api, latestProjectEventSeq(stream.events.events));
  const projectsNote = projectsState.status === "error" ? PROJECTS_UNAVAILABLE_TEXT : undefined;
  const projects = projectsState.status === "ready" ? projectsState.projects : [];

  const selectedId = selection.kind === "agent" ? selection.agentId : null;
  const reload = (): void => { setReloadCount((count) => count + 1); };

  function open(selected: Selection, text: string | null): void {
    setSelection(selected);
    setNotice(text);
    if (selected.kind === "create") requestFocus("agent-create-heading");
    if (selected.kind === "agent") requestFocus("agent-detail-heading");
  }

  const sessionMissing = list.status === "error" && list.error.kind === "session_required";

  return (
    <article className="agents-page">
      <PageHeader
        title="Agents"
        description="Quản lý cấu hình agent: tạo, sửa, sao chép, bật/tắt và xóa mềm, cùng snapshot bất biến và bằng chứng tương thích runtime."
        actions={
          sessionMissing ? undefined : (
            <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => { open({ kind: "create" }, null); }}>
              Tạo agent mới
            </Button>
          )
        }
      />

      <Flex vertical gap={16}>
        {notice === null ? null : <Alert type="success" showIcon role="status" title={notice} />}

        <SectionCard title="Danh sách agent">
          <Flex vertical gap={16}>
            <Form layout="vertical" role="search" aria-label="Tìm và lọc agent" onFinish={() => { setApplied({ ...applied, q: queryText.trim() }); }}>
              <Row gutter={[16, 0]} align="bottom">
                <Col xs={24} md={11}>
                  <Form.Item label="Tìm theo tên hoặc vai trò" htmlFor="agent-search">
                    <Input
                      id="agent-search"
                      type="search"
                      value={queryText}
                      maxLength={100}
                      onChange={(event) => { setQueryText(event.target.value); }}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={7}>
                  <Form.Item label="Vòng đời" htmlFor="agent-lifecycle-filter">
                    <Select
                      id="agent-lifecycle-filter"
                      value={applied.lifecycle}
                      options={LIFECYCLE_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
                      onChange={(value: string) => {
                        if (isLifecycleFilterValue(value)) setApplied({ ...applied, lifecycle: value });
                      }}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={6}>
                  <Form.Item>
                    <Space wrap>
                      <Button htmlType="submit" icon={<SearchOutlined aria-hidden />}>Tìm</Button>
                    </Space>
                  </Form.Item>
                </Col>
              </Row>
            </Form>
            <ListBody
              state={list}
              selectedId={selectedId}
              onSelect={(agentId) => { open({ kind: "agent", agentId }, null); }}
              onRetry={reload}
            />
          </Flex>
        </SectionCard>

        {selection.kind === "create" ? (
          <CreatePanel
            api={api}
            projects={projectOptions(projects, "")}
            projectsNote={projectsNote}
            onCreated={(agent) => {
              reload();
              open({ kind: "agent", agentId: agent.agentId }, `Đã tạo agent «${agent.name}».`);
            }}
            onCancel={() => { open({ kind: "none" }, null); }}
          />
        ) : null}

        {selection.kind === "agent" ? (
          <AgentDetail
            key={selection.agentId}
            api={api}
            agentId={selection.agentId}
            refreshKey={agentSeq}
            projects={projects}
            projectsNote={projectsNote}
            onChanged={reload}
            onCopied={(copy) => {
              reload();
              open({ kind: "agent", agentId: copy.agentId }, `Đã sao chép thành «${copy.name}» (bản nháp).`);
            }}
          />
        ) : null}
      </Flex>
    </article>
  );
}
