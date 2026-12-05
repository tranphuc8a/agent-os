import { useState } from "react";
import { systemApi, type CommandIds, type SystemApi } from "../../api/systemApi.js";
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

  return (
    <section className="card" aria-labelledby="diagnostics-heading">
      <h2 id="diagnostics-heading">Chẩn đoán</h2>
      <p className="muted">
        Lệnh chẩn đoán <code>system.ping</code>: ghi một sự kiện vào nhật ký để kiểm tra đường đi
        trình duyệt, API, SQLite và bus sự kiện. Gửi lại cùng mã lệnh không ghi thêm sự kiện.
      </p>
      <div className="btn-row">
        <button type="button" className="btn" disabled={pending} onClick={() => { void run(); }}>
          Gửi ping
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={pending || lastIds === null}
          onClick={() => { if (lastIds !== null) void run(lastIds); }}
        >
          Gửi lại cùng mã lệnh
        </button>
      </div>
      <p
        className={message?.tone === "error" ? "result result--error" : "result"}
        role={message?.tone === "error" ? "alert" : "status"}
      >
        {pending ? "Đang gửi…" : (message?.text ?? "")}
      </p>
    </section>
  );
}
