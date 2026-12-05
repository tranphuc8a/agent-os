import { useEffect, useRef, useState } from "react";
import type { AgentCompatibilityResult, AgentConfig } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { AgentsApi, RequiredCapabilities } from "./agentsApi.js";
import { describeCompatibility, EVIDENCE_STATUS_LABELS, formatDateTime } from "./agentsView.js";
import "./agents.css";

export function CompatibilityVerdict({ result }: { result: AgentCompatibilityResult }) {
  const view = describeCompatibility(result);
  return (
    <div className={`agent-verdict agent-verdict--${view.tone}`}>
      <p className="agent-verdict__label">
        <span aria-hidden="true">{view.icon} </span>
        Kết luận cho runtime <code>{result.runtimeId}</code>: <strong>{view.label}</strong>
      </p>
      <p>{view.summary}</p>
      <p>
        <span className="muted">Lý do từ backend: </span>
        {result.reason === "" ? "Backend không nêu lý do." : result.reason}
      </p>
      {result.evidence.length === 0 ? (
        <p className="muted">Không có bằng chứng đính kèm.</p>
      ) : (
        <ul>
          {result.evidence.map((evidence, index) => (
            <li key={`${evidence.source}-${String(index)}`}>
              {EVIDENCE_STATUS_LABELS[evidence.status]}: {evidence.source},{" "}
              <time dateTime={evidence.occurredAt}>{formatDateTime(evidence.occurredAt)}</time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; result: AgentCompatibilityResult }
  | { status: "error"; error: ApiClientError };

const CAPABILITY_LABELS: readonly { key: keyof RequiredCapabilities; label: string }[] = [
  { key: "start", label: "Khởi động (start)" },
  { key: "output", label: "Đọc đầu ra (output)" },
  { key: "stop", label: "Dừng (stop)" },
];

/** Asks the backend for the verdict; the browser never decides compatibility itself. */
export function CompatibilityPanel({ api, agent }: { api: AgentsApi; agent: AgentConfig }) {
  const [required, setRequired] = useState<RequiredCapabilities>({ start: true, output: true, stop: true });
  const [state, setState] = useState<State>({ status: "idle" });
  const resultRef = useRef<HTMLDivElement>(null);
  const noneSelected = !required.start && !required.output && !required.stop;

  useEffect(() => {
    if (state.status === "done" || state.status === "error") resultRef.current?.focus();
  }, [state]);

  function run(): void {
    setState({ status: "loading" });
    void api.checkCompatibility(agent.agentId, agent.runtimeId, required).then((result) => {
      setState(result.ok ? { status: "done", result: result.data } : { status: "error", error: result.error });
    });
  }

  return (
    <section className="card" aria-labelledby="agent-compat-heading">
      <h3 id="agent-compat-heading">Tương thích runtime</h3>
      <p className="muted">
        Backend kiểm tra runtime <code>{agent.runtimeId}</code> của bản agent đã lưu. Khi chưa có bằng chứng, kết quả là
        &quot;Chưa xác định&quot;, không phải đạt.
      </p>
      <fieldset className="form-field">
        <legend>Khả năng cần có</legend>
        {CAPABILITY_LABELS.map(({ key, label }) => (
          <label key={key} className="form-choice">
            <input
              type="checkbox"
              checked={required[key]}
              disabled={state.status === "loading"}
              onChange={(event) => { setRequired({ ...required, [key]: event.target.checked }); }}
            />
            {label}
          </label>
        ))}
        {noneSelected ? <p className="form-field__hint">Hãy chọn ít nhất một khả năng.</p> : null}
      </fieldset>
      <div className="btn-row">
        <button type="button" className="btn btn--secondary" disabled={noneSelected || state.status === "loading"} onClick={run}>
          {state.status === "loading" ? "Đang kiểm tra…" : "Kiểm tra bằng chứng runtime"}
        </button>
      </div>
      <div ref={resultRef} tabIndex={-1} aria-live="polite">
        {state.status === "done" ? <CompatibilityVerdict result={state.result} /> : null}
        {state.status === "error" ? <p className="result result--error" role="alert">{state.error.message}</p> : null}
      </div>
    </section>
  );
}
