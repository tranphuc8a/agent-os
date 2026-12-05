import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { Alert, Button, Select } from "antd";
import { useRef, useState } from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { sessionIdSchema, type Session, type SessionLifecycle } from "../../../shared/contracts/index.js";
import type { ShellContext } from "../../app/AppLayout.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { ErrorState } from "../../ui/ErrorState.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { SectionCard } from "../../ui/SectionCard.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { useCommandRunner } from "../runtime/useCommandRunner.js";
import { CommandAnnouncement } from "./CommandAnnouncement.js";
import { CreateSessionDrawer } from "./CreateSessionDrawer.js";
import { buildStartPayload, defaultRuntimeId, EMPTY_CREATE, type CreateErrors, type CreateValues } from "./createForm.js";
import { LifecycleTag } from "./LifecycleTag.js";
import { MessageComposer } from "./MessageComposer.js";
import { RenameModal } from "./RenameModal.js";
import { LockedActionNotes, NativeControlsNote, SessionActionButtons } from "./SessionActionsBar.js";
import { SessionInfo } from "./SessionInfo.js";
import { LinkButton } from "./SessionLinks.js";
import { SessionTable } from "./SessionTable.js";
import { sessionsApi, type SessionFilters, type SessionsApi } from "./sessionsApi.js";
import {
  archiveKey,
  checkMessage,
  continueKey,
  describeStopOutcome,
  draftAfterSend,
  LIFECYCLE_FILTER_OPTIONS,
  renameKey,
  selectableRuntimes,
  SESSION_QUERY_PARAM,
  SESSIONS_ROUTE,
  sessionDetailPath,
  sessionTitle,
  startKey,
  stopKey,
} from "./sessionsView.js";
import { StreamLostAlert } from "./StreamLostAlert.js";
import { TerminalPanel } from "./TerminalPanel.js";
import { useReferenceData } from "./useReferenceData.js";
import { useSessionDetail } from "./useSessionDetail.js";
import { useSessionList } from "./useSessionList.js";
import { useSessionOutput } from "./useSessionOutput.js";
import "./session-terminal.css";

export const PAGE_DESCRIPTION =
  "Phiên làm việc tương tác với runtime (ví dụ Claude Code). Trạng thái chỉ lấy từ backend; chữ xuất hiện trong output không làm đổi trạng thái.";
export const EMPTY_LIST_TEXT =
  "Chưa có phiên nào. Bấm «Tạo phiên» để bắt đầu một phiên với runtime đã sẵn sàng; phiên mới luôn bắt đầu ở «Đang tạo».";
export const EMPTY_FILTERED_TEXT = "Không có phiên nào khớp bộ lọc hiện tại. Hãy bỏ bớt bộ lọc để xem các phiên khác.";
export const STALE_LIST_TEXT = "Không làm mới được danh sách; dữ liệu đang hiển thị có thể đã cũ.";
export const INVALID_ID_TEXT = "Mã phiên trong liên kết không hợp lệ.";

function isBusyWith(busy: ReadonlySet<string>, prefix: string): boolean {
  return Array.from(busy).some((key) => key.startsWith(prefix));
}

function ListScreen({ stream, api }: { stream: EventStreamSnapshot; api: SessionsApi }) {
  const navigate = useNavigate();
  const [filters, setFilters] = useState<SessionFilters>({});
  const list = useSessionList(api, filters, stream);
  const sessions: readonly Session[] = list.state.sessions ?? [];
  const reference = useReferenceData(api, sessions, stream);
  const { runner, snapshot } = useCommandRunner();
  const [createOpen, setCreateOpen] = useState(false);
  const [values, setValues] = useState<CreateValues>(EMPTY_CREATE);
  const [errors, setErrors] = useState<CreateErrors>({});
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);

  const runtimes = reference.runtimes.state;
  const projects = reference.projects.state;
  const filtered = filters.lifecycle !== undefined || (filters.projectId !== undefined && filters.projectId !== "");
  const creating = isBusyWith(snapshot.busy, "start:");

  function openCreate(): void {
    setValues((current) =>
      current.runtimeId === "" ? { ...current, runtimeId: defaultRuntimeId(runtimes.data ?? []) } : current,
    );
    setCreateOpen(true);
  }

  function reloadAll(): void {
    list.reload();
    reference.runtimes.reload();
    reference.projects.reload();
    reference.agents.reload();
  }

  function submit(): void {
    const ready = new Set(selectableRuntimes(runtimes.data ?? []).map((runtime) => runtime.runtimeId));
    const built = buildStartPayload(values, ready);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setSubmitError(undefined);
    const { payload } = built;
    void runner
      .run({
        key: startKey(payload),
        progress: "Đang tạo phiên…",
        call: (ids) => api.startSession(payload, ids),
        success: (session) =>
          `Đã tạo ${sessionTitle(session)}. Phiên đang ở «Đang tạo» cho tới khi runtime xác nhận; chưa có nghĩa là đã chạy.`,
        failure: "Không thể tạo phiên",
      })
      .then((result) => {
        if (result === undefined) return;
        if (result.ok) {
          setCreateOpen(false);
          setValues(EMPTY_CREATE);
          list.reload();
          void navigate(sessionDetailPath(result.data.sessionId));
          return;
        }
        const announced = runner.getSnapshot().announcement;
        setSubmitError(announced?.tone === "error" ? announced.text : result.error.message);
      });
  }

  const state = list.state;
  let body;
  if (state.sessions === null) {
    body =
      state.phase === "error" && state.error !== null ? (
        <ErrorState
          kind={state.error.kind}
          title="Không tải được danh sách phiên"
          correlationId={state.error.correlationId}
          {...(state.error.kind === "session_required" ? {} : { onRetry: list.reload })}
        />
      ) : (
        <LoadingBlock label="Đang tải danh sách phiên…" />
      );
  } else {
    body = (
      <>
        {state.phase === "error" && state.error !== null ? (
          <Alert className="st-composer__reason" type="warning" showIcon title={STALE_LIST_TEXT} />
        ) : null}
        <SessionTable
          sessions={state.sessions}
          refs={reference.refs}
          empty={<EmptyState description={filtered ? EMPTY_FILTERED_TEXT : EMPTY_LIST_TEXT} />}
        />
        {state.nextCursor === undefined ? null : (
          <div className="st-more">
            <Button loading={state.loadingMore} onClick={list.loadMore}>
              Tải thêm phiên cũ hơn
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="st-screen">
      <PageHeader
        title="Phiên làm việc (Sessions)"
        description={PAGE_DESCRIPTION}
        actions={
          <>
            <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={openCreate}>
              Tạo phiên
            </Button>
            <Button icon={<ReloadOutlined aria-hidden />} onClick={reloadAll}>
              Làm mới
            </Button>
          </>
        }
      />
      <StreamLostAlert status={stream.status} onReload={reloadAll} />
      <CommandAnnouncement announcement={snapshot.announcement} />
      <SectionCard title="Danh sách phiên">
        <div className="st-filters">
          <div className="st-filter">
            <label className="st-filter__label" htmlFor="st-filter-lifecycle">Trạng thái</label>
            <Select
              id="st-filter-lifecycle"
              allowClear
              placeholder="Tất cả trạng thái"
              value={filters.lifecycle}
              options={LIFECYCLE_FILTER_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
              onChange={(value: SessionLifecycle | undefined) => {
                setFilters((current) => ({ ...current, lifecycle: value }));
              }}
            />
          </div>
          <div className="st-filter">
            <label className="st-filter__label" htmlFor="st-filter-project">Project</label>
            <Select
              id="st-filter-project"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Tất cả project"
              value={filters.projectId}
              options={(projects.data ?? []).map((project) => ({ value: project.projectId, label: project.name }))}
              onChange={(value: string | undefined) => {
                setFilters((current) => ({ ...current, projectId: value }));
              }}
            />
          </div>
        </div>
        {body}
      </SectionCard>
      <CreateSessionDrawer
        open={createOpen}
        api={api}
        values={values}
        errors={errors}
        submitError={submitError}
        busy={creating}
        runtimes={runtimes}
        projects={projects}
        agents={reference.agents.state.data ?? []}
        onChange={(next) => {
          setValues(next);
          setSubmitError(undefined);
          setErrors({});
        }}
        onSubmit={submit}
        onClose={() => {
          setCreateOpen(false);
        }}
        onRetryRuntimes={reference.runtimes.reload}
      />
    </div>
  );
}

function DetailScreen({ stream, api, sessionId }: { stream: EventStreamSnapshot; api: SessionsApi; sessionId: string }) {
  const detail = useSessionDetail(api, sessionId, stream);
  const session = detail.state.session;
  const reference = useReferenceData(api, session === null ? [] : [session], stream);
  const output = useSessionOutput({
    api,
    sessionId,
    sessionLoaded: session !== null,
    outputCursor: session?.outputCursor,
    stream,
  });
  const { runner, snapshot } = useCommandRunner();
  const [follow, setFollow] = useState(true);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | undefined>(undefined);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameError, setRenameError] = useState<string | undefined>(undefined);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  function reloadAll(): void {
    detail.reload();
    output.retry();
  }

  function announcedError(fallback: string): string {
    const announced = runner.getSnapshot().announcement;
    return announced?.tone === "error" ? announced.text : fallback;
  }

  function send(): void {
    const checked = checkMessage(draftRef.current);
    if (!checked.ok) {
      setDraftError(checked.message);
      return;
    }
    setDraftError(undefined);
    const message = checked.value;
    void runner
      .run({
        key: continueKey(sessionId, message),
        progress: "Đang gửi tin nhắn…",
        call: (ids) => api.continueSession(sessionId, message, ids),
        success: () => "Đã gửi tin nhắn. Phản hồi của runtime sẽ hiện trong output.",
        failure: "Không thể gửi tin nhắn",
      })
      .then((result) => {
        if (result === undefined) return;
        setDraft((current) => (current === message ? draftAfterSend(current, result.ok) : current));
        detail.reload();
      });
  }

  function stop(): void {
    void runner
      .run({
        key: stopKey(sessionId),
        progress: "Đang dừng phiên… chờ runtime xác nhận.",
        call: (ids) => api.stopSession(sessionId, ids),
        success: describeStopOutcome,
        failure: "Không thể dừng phiên",
      })
      .then(() => {
        detail.reload();
      });
  }

  function archive(): void {
    void runner
      .run({
        key: archiveKey(sessionId),
        progress: "Đang lưu trữ phiên…",
        call: (ids) => api.archiveSession(sessionId, ids),
        success: () => "Đã lưu trữ phiên.",
        failure: "Không thể lưu trữ phiên",
      })
      .then(() => {
        detail.reload();
      });
  }

  function rename(name: string): void {
    setRenameError(undefined);
    void runner
      .run({
        key: renameKey(sessionId, name),
        progress: "Đang đổi tên phiên…",
        call: (ids) => api.renameSession(sessionId, name, ids),
        success: (renamed) => `Đã đổi tên phiên thành «${sessionTitle(renamed)}».`,
        failure: "Không thể đổi tên phiên",
      })
      .then((result) => {
        if (result === undefined) return;
        if (result.ok) {
          setRenameOpen(false);
          return;
        }
        setRenameError(announcedError(result.error.message));
      });
  }

  const header = (title: string) => (
    <PageHeader
      title={title}
      breadcrumb={[{ title: <Link to={SESSIONS_ROUTE}>Sessions</Link> }, { title }]}
      {...(session === null ? {} : { tags: <LifecycleTag lifecycle={session.lifecycle} live /> })}
      {...(session === null
        ? {}
        : {
            actions: (
              <SessionActionButtons
                session={session}
                stopping={snapshot.busy.has(stopKey(sessionId))}
                archiving={snapshot.busy.has(archiveKey(sessionId))}
                onRename={() => {
                  setRenameError(undefined);
                  setRenameOpen(true);
                }}
                onStop={stop}
                onArchive={archive}
                onReload={reloadAll}
              />
            ),
          })}
    />
  );

  if (session === null) {
    const failure = detail.state.error;
    return (
      <div className="st-screen">
        {header("Phiên làm việc")}
        {detail.state.phase === "error" && failure !== null ? (
          failure.code === "SESSION_NOT_FOUND" ? (
            <Alert
              type="error"
              showIcon
              title="Không tìm thấy phiên"
              description={failure.message}
              action={<LinkButton to={SESSIONS_ROUTE}>Về danh sách phiên</LinkButton>}
            />
          ) : (
            <ErrorState
              kind={failure.kind}
              title="Không tải được phiên"
              correlationId={failure.correlationId}
              {...(failure.kind === "session_required" ? {} : { onRetry: detail.reload })}
            />
          )
        ) : (
          <LoadingBlock label="Đang tải phiên…" />
        )}
      </div>
    );
  }

  const title = sessionTitle(session);
  return (
    <div className="st-screen">
      {header(title)}
      <StreamLostAlert status={stream.status} onReload={reloadAll} />
      {detail.state.phase === "error" && detail.state.error !== null ? (
        <Alert type="warning" showIcon title={STALE_LIST_TEXT} description={detail.state.error.message} />
      ) : null}
      <CommandAnnouncement announcement={snapshot.announcement} />
      <SectionCard title="Thông tin phiên">
        <SessionInfo session={session} refs={reference.refs} />
        <LockedActionNotes session={session} />
        <NativeControlsNote />
      </SectionCard>
      <SectionCard title="Output">
        <TerminalPanel
          state={output.state}
          phase={output.phase}
          error={output.error}
          working={output.working}
          follow={follow}
          onFollowChange={setFollow}
          onLoadOlder={output.loadOlder}
          onLoadNewer={output.loadNewer}
          onJumpToEnd={() => {
            setFollow(true);
            output.jumpToEnd();
          }}
          onRetry={output.retry}
        />
      </SectionCard>
      <SectionCard title="Gửi tin nhắn">
        <MessageComposer
          lifecycle={session.lifecycle}
          draft={draft}
          onDraftChange={(next) => {
            setDraft(next);
            setDraftError(undefined);
          }}
          busy={isBusyWith(snapshot.busy, `continue:${sessionId}:`)}
          error={draftError}
          onSend={send}
        />
      </SectionCard>
      <RenameModal
        open={renameOpen}
        initialName={session.name ?? ""}
        busy={isBusyWith(snapshot.busy, `rename:${sessionId}:`)}
        error={renameError}
        onSubmit={rename}
        onCancel={() => {
          setRenameOpen(false);
        }}
      />
    </div>
  );
}

export type SessionsPageProps = { stream: EventStreamSnapshot; api?: SessionsApi };

/** MOD-05 UI: the list at `/sessions` and one session (output, actions) at `/sessions?session=<id>`. One shared event stream, no second EventSource. */
export function SessionsPage({ stream, api = sessionsApi }: SessionsPageProps) {
  const [params] = useSearchParams();
  const raw = params.get(SESSION_QUERY_PARAM);
  if (raw === null || raw === "") return <ListScreen stream={stream} api={api} />;
  const id = sessionIdSchema.safeParse(raw);
  if (!id.success) {
    return (
      <div className="st-screen">
        <PageHeader title="Phiên làm việc" />
        <Alert
          type="error"
          showIcon
          title={INVALID_ID_TEXT}
          action={<LinkButton to={SESSIONS_ROUTE}>Về danh sách phiên</LinkButton>}
        />
      </div>
    );
  }
  return <DetailScreen key={id.data} stream={stream} api={api} sessionId={id.data} />;
}

/** Route element: takes the shared event stream from the shell's outlet context. */
export function SessionsRoute() {
  const { stream } = useOutletContext<ShellContext>();
  return <SessionsPage stream={stream} />;
}
