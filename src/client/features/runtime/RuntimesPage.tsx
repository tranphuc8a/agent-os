import { useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";
import type { RuntimeDescriptor } from "../../../shared/contracts/index.js";
import type { ShellContext } from "../../app/AppLayout.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import { useRemote } from "../projects/useRemote.js";
import type { LoadState } from "../projects/loadState.js";
import { runtimeApi, type RuntimeApi, type RuntimeEntry } from "./runtimeApi.js";
import { useCommandRunner } from "./useCommandRunner.js";
import { REGISTER_PATH_ID, RegisterForm } from "./RegisterForm.js";
import { RuntimeCard } from "./RuntimeCard.js";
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
import "../agents/agents.css";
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
  onProbe,
  onRetry,
}: {
  state: LoadState<RuntimeEntry[]>;
  busy: ReadonlySet<string>;
  onProbe: (runtime: RuntimeDescriptor) => void;
  onRetry: () => void;
}) {
  if (state.data === null) {
    if (state.phase === "error") {
      return (
        <div>
          <p className="result result--error" role="alert">{describeError(state.error)}</p>
          {state.error.kind === "session_required" ? null : (
            <button type="button" className="btn btn--secondary" onClick={onRetry}>Thử tải lại</button>
          )}
        </div>
      );
    }
    return <p className="muted" role="status">{LOADING_TEXT}</p>;
  }
  if (state.data.length === 0) return <p className="muted">{EMPTY_TEXT}</p>;
  const commandBusy = isListCommandBusy(busy);
  return (
    <>
      {state.phase === "error" ? <p className="notice" role="alert">{STALE_ERROR_TEXT} {describeError(state.error)}</p> : null}
      <ul className="runtime-list">
        {sortRuntimes(state.data).map(({ runtime, capabilities }) => (
          <li key={runtime.runtimeId}>
            <RuntimeCard
              runtime={runtime}
              capabilities={capabilities}
              probing={busy.has(probeKey(runtime.runtimeId))}
              blocked={commandBusy}
              onProbe={onProbe}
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

  return (
    <article className="page runtimes-page">
      <header className="page__header">
        <h1>Runtime</h1>
      </header>
      <p className="lead">
        Runtime là CLI agent cài trên máy (Claude Code, Gemini CLI, Antigravity CLI). Trang này tìm, đăng ký và kiểm tra
        runtime; mọi khả năng chỉ được coi là có khi có bằng chứng đã xác minh.
      </p>
      <p className="notice">
        Chưa xác minh khả năng thì không thể bắt đầu phiên. {REAL_SESSION_VERIFY_NOTE}
      </p>
      {stream.status === "open" ? null : <p className="notice" role="status">{STREAM_STALE_TEXT}</p>}

      <section className="card" aria-labelledby="runtime-actions-heading">
        <h2 id="runtime-actions-heading">Thao tác</h2>
        {sessionMissing ? null : (
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              aria-disabled={anyBusy}
              onClick={discover}
            >
              {busy.has(DISCOVER_KEY) ? "Đang tìm runtime…" : "Tìm runtime"}
            </button>
            <button type="button" className="btn btn--secondary" onClick={list.reload}>
              Làm mới
            </button>
          </div>
        )}
        <p className="form-field__hint">
          «Tìm runtime» quét PATH của máy theo tên CLI đã biết và chỉ đọc phiên bản; nó không cài gì và không chạy phiên làm việc.
        </p>
        <div className="runtime-live">
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={announcement?.tone === "ok" || announcement?.tone === "progress" ? `runtime-live__msg runtime-live__msg--${announcement.tone}` : "runtime-live__msg"}
          >
            {announcement?.tone === "ok" || announcement?.tone === "progress" ? announcement.text : ""}
          </p>
          <p
            role="alert"
            className={announcement?.tone === "error" ? "result result--error runtime-live__msg" : "runtime-live__msg"}
          >
            {announcement?.tone === "error" ? announcement.text : ""}
          </p>
        </div>
      </section>

      <section className="card" aria-labelledby="runtime-list-heading">
        <h2 id="runtime-list-heading">Danh sách runtime</h2>
        <RuntimeListBody state={list.state} busy={busy} onProbe={probe} onRetry={list.reload} />
      </section>

      {sessionMissing ? null : (
        <section className="card" aria-labelledby="runtime-register-heading">
          <h2 id="runtime-register-heading">Đăng ký thủ công</h2>
          <p className="muted">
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
        </section>
      )}
    </article>
  );
}

/** Route element: takes the shared event stream from the shell's outlet context. */
export function RuntimesRoute() {
  const { stream } = useOutletContext<ShellContext>();
  return <RuntimesPage stream={stream} />;
}
