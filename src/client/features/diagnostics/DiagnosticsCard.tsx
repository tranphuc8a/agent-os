import { SendOutlined, RedoOutlined } from "@ant-design/icons";
import { Alert, Button, Space } from "antd";
import { useState } from "react";
import { systemApi, type CommandIds, type SystemApi } from "../../api/systemApi.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { describePing, type PingMessage } from "./pingMessages.js";

/** Diagnostic card for the skeleton command `system.ping` (real round trip, no simulated data). */
export function DiagnosticsCard({ api = systemApi }: { api?: SystemApi }) {
  const [pending, setPending] = useState(false);
  const [lastIds, setLastIds] = useState<CommandIds | null>(null);
  const [message, setMessage] = useState<PingMessage | null>(null);

  async function run(ids?: CommandIds): Promise<void> {
    setPending(true);
    setMessage(null);
    try {
      const outcome = await api.pingSystem(undefined, ids);
      setLastIds({ commandId: outcome.commandId, correlationId: outcome.correlationId });
      setMessage(describePing(outcome));
    } finally {
      setPending(false);
    }
  }

  const isError = message?.tone === "error";
  return (
    <SectionCard title="Chẩn đoán">
      <p className="ui-muted">
        Lệnh chẩn đoán <code>system.ping</code>: ghi một sự kiện vào nhật ký để kiểm tra đường đi
        trình duyệt, API, SQLite và bus sự kiện. Gửi lại cùng mã lệnh không ghi thêm sự kiện.
      </p>
      <Space wrap>
        <Button type="primary" icon={<SendOutlined aria-hidden />} disabled={pending} onClick={() => { void run(); }}>
          Gửi ping
        </Button>
        <Button
          icon={<RedoOutlined aria-hidden />}
          disabled={pending || lastIds === null}
          onClick={() => { if (lastIds !== null) void run(lastIds); }}
        >
          Gửi lại cùng mã lệnh
        </Button>
      </Space>
      <div className="ui-diag-result" aria-live="polite">
        {pending ? <span className="ui-muted">Đang gửi…</span> : null}
        {!pending && message !== null ? (
          <Alert
            showIcon
            type={isError ? "error" : "success"}
            role={isError ? "alert" : "status"}
            title={message.text}
          />
        ) : null}
      </div>
    </SectionCard>
  );
}
