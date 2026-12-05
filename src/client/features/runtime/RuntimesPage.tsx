import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { Alert, Button, Space } from "antd";
import { useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";
import type { RuntimeDescriptor } from "../../../shared/contracts/index.js";
import type { ShellContext } from "../../app/AppLayout.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { LoadErrorAlert } from "../../ui/LoadErrorAlert.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { SectionCard } from "../../ui/SectionCard.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import { useRemote } from "../projects/useRemote.js";
import type { LoadState } from "../projects/loadState.js";
import { runtimeApi, type RuntimeApi, type RuntimeEntry } from "./runtimeApi.js";
import type { Announcement } from "./commandRunner.js";
import { useCommandRunner } from "./useCommandRunner.js";
import { REGISTER_PATH_ID, RegisterForm } from "./RegisterForm.js";
import { RuntimeCard } from "./RuntimeCard.js";
import { VerifyDialog } from "./VerifyDialog.js";
import { startVerification, verifyButtonId, verifyKey } from "./verifyFlow.js";
import {
  buildRegisterInput,
  DISCOVER_KEY,
  describeError,
  EMPTY_REGISTER,
  INITIAL_RECONNECT_TRACKER,
  isListCommandBusy,
  isPathErrorCode,
  isRegisterBusy,
  KIND_LABELS,
  latestRuntimeEventSeq,
  probeKey,
  REAL_SESSION_VERIFY_NOTE,
  registerKey,
  describeLifecycle,
  sortRuntimes,
  STREAM_STALE_TEXT,
  summarizeDiscovery,
  trackReconnect,
  type RegisterValues,
} from "./runtimeView.js";
import "./runtime.css";

export const LOADING_TEXT = "Đang tải danh sách runtime…";
export const EMPTY_TEXT =
  "Chưa có runtime nào được ghi nhận. Bấm «Tìm runtime» để quét PATH trên máy, hoặc đăng ký thủ công bên dưới.";
export const STALE_ERROR_TEXT = "Không làm mới được danh sách; dữ liệu đang hiển thị có thể đã cũ.";
export const PROBE_SLOW_TEXT = "Kiểm tra chạy CLI thật nên có thể mất vài giây.";
export const PATH_FIELD_FAILURE_TEXT =
  "Chưa đăng ký được runtime: hãy sửa đường dẫn ở ô nhập (lỗi hiện ngay dưới ô).";

function useReconnectCount(status: string): number {
  const [tracker, setTracker] = useState(INITIAL_RECONNECT_TRACKER);
  useEffect(() => {
    setTracker((previous) => trackReconnect(previous, status));
  }, [status]);
  return tracker.reconnects;
}

export function RuntimeListBody({
  state,
  busy,
  announcement,
  onProbe,
  onVerify,
  onRetry,
}: {
  state: LoadState<RuntimeEntry[]>;
  busy: ReadonlySet<string>;
  announcement?: Announcement | null;
  onProbe: (runtime: RuntimeDescriptor) => void;
  onVerify: (runtime: RuntimeDescriptor) => void;
  onRetry: () => void;
}) {
  if (state.data === null) {
    if (state.phase === "error") {
      return (
        <LoadErrorAlert
          message={describeError(state.error)}
          onRetry={state.error.kind === "session_required" ? undefined : onRetry}
        />
      );
    }
    return <LoadingBlock label={LOADING_TEXT} />;
  }
  if (state.data.length === 0) return <EmptyState description={EMPTY_TEXT} />;
  const commandBusy = isListCommandBusy(busy);
  return (
    <>
      {state.phase === "error" ? (
        <Alert className="ui-notice" type="warning" showIcon role="alert" title={`${STALE_ERROR_TEXT} ${describeError(state.error)}`} />
      ) : null}
      <ul className="runtime-list">
        {sortRuntimes(state.data).map(({ runtime, capabilities }) => (
          <li key={runtime.runtimeId}>
            <RuntimeCard
              runtime={runtime}
              capabilities={capabilities}
              probing={busy.has(probeKey(runtime.runtimeId))}
              verifying={busy.has(verifyKey(runtime.runtimeId))}
              blocked={commandBusy}
              verifyMessage={announcement?.key === verifyKey(runtime.runtimeId) ? announcement : null}
              onProbe={onProbe}
              onVerify={onVerify}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

type RuntimesPageProps = { stream: EventStreamSnapshot; api?: RuntimeApi };

/** MOD-01 UI: runtime list, capability evidence, discover/probe/register. One shared event stream, no second EventSource. */
export function RuntimesPage({ stream, api = runtimeApi }: RuntimesPageProps) {
  const reconnects = useReconnectCount(stream.status);
  const refreshToken = latestRuntimeEventSeq(stream.events.events) + reconnects;
  const list = useRemote((signal) => api.loadRuntimes(signal), "runtimes", refreshToken);
  const { runner, snapshot } = useCommandRunner();
  const [register, setRegister] = useState<RegisterValues>(EMPTY_REGISTER);
  const [pathError, setPathError] = useState<string | undefined>(undefined);
  const [verifyTarget, setVerifyTarget] = useState<RuntimeDescriptor | null>(null);
  const requestFocus = useFocusRequest();

  const { busy, announcement } = snapshot;
  const anyBusy = busy.size > 0;
  const sessionMissing = list.state.phase === "error" && list.state.error.kind === "session_required";

  function discover(): void {
    if (anyBusy) return;
    void runner
      .run({
        key: DISCOVER_KEY,
        progress: `Đang tìm runtime trên máy… ${PROBE_SLOW_TEXT}`,
        call: (ids) => api.discover(ids),
        success: (data) => summarizeDiscovery(data.runtimes),
        failure: "Không thể tìm runtime",
      })
      .then((result) => {
        if (result?.ok === true) list.reload();
      });
  }

  function probe(runtime: RuntimeDescriptor): void {
    if (isListCommandBusy(busy)) return;
    const name = runtime.name;
    void runner
      .run({
        key: probeKey(runtime.runtimeId),
        progress: `Đang kiểm tra ${name}… ${PROBE_SLOW_TEXT}`,
        call: (ids) => api.probe(runtime.runtimeId, ids),
        success: (data) =>
          `Đã kiểm tra xong ${name}: trạng thái ${describeLifecycle(data.lifecycle).label}. Xem khả năng và bằng chứng bên dưới.`,
        failure: `Không thể kiểm tra ${name}`,
      })
      .then((result) => {
        if (result?.ok === true) list.reload();
      });
  }

  function requestVerify(runtime: RuntimeDescriptor): void {
    if (isListCommandBusy(busy) || busy.has(verifyKey(runtime.runtimeId)) || busy.has(probeKey(runtime.runtimeId))) return;
    setVerifyTarget(runtime);
  }

  function closeVerifyDialog(): void {
    const target = verifyTarget;
    setVerifyTarget(null);
    if (target !== null) requestFocus(verifyButtonId(target.runtimeId));
  }

  function confirmVerify(): void {
    const runtime = verifyTarget;
    if (runtime === null) return;
    closeVerifyDialog();
    void startVerification({ runner, api, runtime, acknowledged: true }).then((result) => {
      if (result !== undefined) list.reload();
    });
  }

  function submitRegister(): void {
    if (anyBusy) return;
    const built = buildRegisterInput(register);
    if (!built.ok) {
      setPathError(built.message);
      requestFocus(REGISTER_PATH_ID);
      return;
    }
    setPathError(undefined);
    const { kind } = built.value;
    void runner
      .run({
        key: registerKey(built.value),
        progress: "Đang đăng ký runtime…",
        call: (ids) => api.register(built.value, ids),
        success: (data) => `Đã đăng ký ${data.name}. Hãy bấm «Kiểm tra» để xác minh phiên bản và đăng nhập.`,
        failure: `Không thể đăng ký ${KIND_LABELS[kind]}`,
        describeFailure: (error) => (isPathErrorCode(error.code) ? PATH_FIELD_FAILURE_TEXT : undefined),
      })
      .then((result) => {
        if (result === undefined) return;
        if (result.ok) {
          setRegister({ kind, executablePath: "" });
          list.reload();
          return;
        }
        if (isPathErrorCode(result.error.code)) {
          setPathError(result.error.message);
          requestFocus(REGISTER_PATH_ID);
        }
      });
  }

  const registerBusy = isRegisterBusy(busy);

  const pageAnnouncement = announcement !== null && announcement.key.startsWith("verify:") ? null : announcement;

  return (
    <article className="runtimes-page">
      <PageHeader
        title="Runtime"
        description="Runtime là CLI agent cài trên máy (Claude Code, Gemini CLI, Antigravity CLI). Trang này tìm, đăng ký và kiểm tra runtime; mọi khả năng chỉ được coi là có khi có bằng chứng đã xác minh."
      />
      <div className="runtime-stack">
        <Alert
          type="info"
          showIcon
          role="note"
          title="Chưa xác minh khả năng thì không thể bắt đầu phiên."
          description={REAL_SESSION_VERIFY_NOTE}
        />
        {stream.status === "open" ? null : <Alert type="warning" showIcon role="status" title={STREAM_STALE_TEXT} />}

        <SectionCard title="Thao tác">
          {sessionMissing ? null : (
            <Space wrap size={[8, 8]}>
              <Button
                type="primary"
                icon={<SearchOutlined aria-hidden />}
                loading={busy.has(DISCOVER_KEY)}
                aria-disabled={anyBusy}
                onClick={discover}
              >
                {busy.has(DISCOVER_KEY) ? "Đang tìm runtime…" : "Tìm runtime"}
              </Button>
              <Button icon={<ReloadOutlined aria-hidden />} onClick={list.reload}>
                Làm mới
              </Button>
            </Space>
          )}
          <p className="ui-muted runtime-hint">
            «Tìm runtime» quét PATH của máy theo tên CLI đã biết và chỉ đọc phiên bản; nó không cài gì và không chạy phiên làm việc.
          </p>
          <div className="runtime-live">
            <div role="status" aria-live="polite" aria-atomic="true">
              {pageAnnouncement?.tone === "ok" || pageAnnouncement?.tone === "progress" ? (
                <Alert
                  type={pageAnnouncement.tone === "ok" ? "success" : "info"}
                  showIcon
                  role="none"
                  title={pageAnnouncement.text}
                />
              ) : null}
            </div>
            <div role="alert">
              {pageAnnouncement?.tone === "error" ? <Alert type="error" showIcon role="none" title={pageAnnouncement.text} /> : null}
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Danh sách runtime">
          <RuntimeListBody
            state={list.state}
            busy={busy}
            announcement={announcement}
            onProbe={probe}
            onVerify={requestVerify}
            onRetry={list.reload}
          />
        </SectionCard>

        {sessionMissing ? null : (
          <SectionCard title="Đăng ký thủ công">
            <p className="ui-muted runtime-hint">
              Dùng khi runtime không nằm trong PATH. Lỗi hiện ngay dưới ô nhập; Agent OS không in lại đường dẫn bạn nhập trong thông báo lỗi.
            </p>
            <RegisterForm
              values={register}
              pathError={pathError}
              busy={registerBusy}
              blocked={anyBusy && !registerBusy}
              onChange={(values) => {
                setRegister(values);
                setPathError(undefined);
              }}
              onSubmit={submitRegister}
            />
          </SectionCard>
        )}
      </div>
      {verifyTarget === null ? null : (
        <VerifyDialog key={verifyTarget.runtimeId} runtime={verifyTarget} busy={busy.has(verifyKey(verifyTarget.runtimeId))} onConfirm={confirmVerify} onCancel={closeVerifyDialog} />
      )}
    </article>
  );
}

/** Route element: takes the shared event stream from the shell's outlet context. */
export function RuntimesRoute() {
  const { stream } = useOutletContext<ShellContext>();
  return <RuntimesPage stream={stream} />;
}
