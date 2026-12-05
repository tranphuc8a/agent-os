import { SafetyCertificateOutlined } from "@ant-design/icons";
import { Alert, Button, Checkbox, Flex, Space, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import type { AgentCompatibilityResult, AgentConfig } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { SectionCard } from "../../ui/SectionCard.js";
import type { AgentsApi, RequiredCapabilities } from "./agentsApi.js";
import { COMPATIBILITY_ALERT_TYPES, describeCompatibility, EVIDENCE_STATUS_LABELS, formatDateTime } from "./agentsView.js";

export function CompatibilityVerdict({ result }: { result: AgentCompatibilityResult }) {
  const view = describeCompatibility(result);
  return (
    <Alert
      className={`agent-verdict agent-verdict--${view.tone}`}
      type={COMPATIBILITY_ALERT_TYPES[view.tone]}
      showIcon
      role="group"
      title={
        <>
          Kết luận cho runtime <code>{result.runtimeId}</code>: <strong>{view.label}</strong>
        </>
      }
      description={
        <Flex vertical gap={8}>
          <span>{view.summary}</span>
          <span>
            <span className="ui-muted">Lý do từ backend: </span>
            {result.reason === "" ? "Backend không nêu lý do." : result.reason}
          </span>
          {result.evidence.length === 0 ? (
            <span className="ui-muted">Không có bằng chứng đính kèm.</span>
          ) : (
            <ul className="ui-plain-list">
              {result.evidence.map((evidence, index) => (
                <li key={`${evidence.source}-${String(index)}`}>
                  {EVIDENCE_STATUS_LABELS[evidence.status]}: {evidence.source},{" "}
                  <time dateTime={evidence.occurredAt}>{formatDateTime(evidence.occurredAt)}</time>
                </li>
              ))}
            </ul>
          )}
        </Flex>
      }
    />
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
    <SectionCard title="Tương thích runtime">
      <Flex vertical gap={12}>
        <Typography.Text type="secondary">
          Backend kiểm tra runtime <code>{agent.runtimeId}</code> của bản agent đã lưu. Khi chưa có bằng chứng, kết quả là
          &quot;Chưa xác định&quot;, không phải đạt.
        </Typography.Text>
        <fieldset className="agents-fieldset">
          <legend>Khả năng cần có</legend>
          <Space wrap size={[16, 4]}>
            {CAPABILITY_LABELS.map(({ key, label }) => (
              <Checkbox
                key={key}
                checked={required[key]}
                disabled={state.status === "loading"}
                onChange={(event) => {
                  setRequired({ ...required, [key]: event.target.checked });
                }}
              >
                {label}
              </Checkbox>
            ))}
          </Space>
          {noneSelected ? <p className="agents-hint">Hãy chọn ít nhất một khả năng.</p> : null}
        </fieldset>
        <div>
          <Button
            icon={<SafetyCertificateOutlined aria-hidden />}
            disabled={noneSelected || state.status === "loading"}
            loading={state.status === "loading"}
            onClick={run}
          >
            {state.status === "loading" ? "Đang kiểm tra…" : "Kiểm tra bằng chứng runtime"}
          </Button>
        </div>
        <div ref={resultRef} tabIndex={-1} aria-live="polite">
          {state.status === "done" ? <CompatibilityVerdict result={state.result} /> : null}
          {state.status === "error" ? <Alert type="error" showIcon role="alert" title={state.error.message} /> : null}
        </div>
      </Flex>
    </SectionCard>
  );
}
