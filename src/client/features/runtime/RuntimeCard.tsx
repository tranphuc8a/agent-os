import type { RuntimeDescriptor } from "../../../shared/contracts/index.js";
import { formatDateTime, shortId } from "../agents/agentsView.js";
import type { CapabilityLoad } from "./runtimeApi.js";
import { CapabilityPanel, EvidenceList } from "./CapabilityPanel.js";
import { RuntimeLifecycleBadge } from "./RuntimeBadges.js";
import { describeLifecycle, describeReason, KIND_LABELS, sourceLabel } from "./runtimeView.js";
import "./runtime.css";

export const NO_PATH_TEXT = "Chưa có (chưa tìm thấy tệp thực thi)";
export const NO_VERSION_TEXT = "Chưa xác định";

export function ReasonBlock({ runtime }: { runtime: RuntimeDescriptor }) {
  if (runtime.lifecycle === "ready" || runtime.reason === undefined) return null;
  const reason = describeReason(runtime.reason);
  return (
    <div className="runtime-reason">
      <p>
        <strong>Lý do:</strong> {reason.message} <span className="muted">(mã <code>{reason.code}</code>)</span>
      </p>
      <p>
        <strong>Bước tiếp theo:</strong> {reason.nextAction}
      </p>
    </div>
  );
}

type RuntimeCardProps = {
  runtime: RuntimeDescriptor;
  capabilities: CapabilityLoad;
  probing: boolean;
  blocked: boolean;
  onProbe: (runtime: RuntimeDescriptor) => void;
};

export function RuntimeCard({ runtime, capabilities, probing, blocked, onProbe }: RuntimeCardProps) {
  const headingId = `runtime-${runtime.runtimeId}-heading`;
  const view = describeLifecycle(runtime.lifecycle);
  const inactive = probing || blocked;
  return (
    <article className="runtime-card" aria-labelledby={headingId}>
      <header className="runtime-card__header">
        <h3 id={headingId}>{runtime.name}</h3>
        <RuntimeLifecycleBadge lifecycle={runtime.lifecycle} />
        <span className="muted">Mã {shortId(runtime.runtimeId)}</span>
      </header>
      <p>{view.description}</p>
      <ReasonBlock runtime={runtime} />
      <dl className="facts runtime-facts">
        <div>
          <dt>Loại</dt>
          <dd>{KIND_LABELS[runtime.kind]}</dd>
        </div>
        <div>
          <dt>Nguồn</dt>
          <dd>{sourceLabel(runtime.source)}</dd>
        </div>
        <div>
          <dt>Phiên bản</dt>
          <dd>{runtime.installedVersion ?? NO_VERSION_TEXT}</dd>
        </div>
        <div>
          <dt>Đường dẫn thực thi</dt>
          <dd>{runtime.executablePath === undefined ? NO_PATH_TEXT : <code className="runtime-path">{runtime.executablePath}</code>}</dd>
        </div>
        <div>
          <dt>Kiểm tra gần nhất</dt>
          <dd>
            <time dateTime={runtime.checkedAt}>{formatDateTime(runtime.checkedAt)}</time>
          </dd>
        </div>
      </dl>
      <CapabilityPanel runtimeId={runtime.runtimeId} load={capabilities} />
      <EvidenceList title="Bằng chứng trạng thái" evidence={runtime.evidence} />
      <div className="btn-row">
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={inactive}
          aria-label={`${probing ? "Đang kiểm tra" : "Kiểm tra"} ${runtime.name} (mã ${shortId(runtime.runtimeId)})`}
          onClick={() => {
            if (!inactive) onProbe(runtime);
          }}
        >
          {probing ? "Đang kiểm tra…" : "Kiểm tra"}
        </button>
      </div>
    </article>
  );
}
