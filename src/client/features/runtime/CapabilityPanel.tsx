import { CAPABILITY_NAMES, type EvidenceRef } from "../../../shared/contracts/index.js";
import { EVIDENCE_STATUS_LABELS, formatDateTime, shortId } from "../agents/agentsView.js";
import type { CapabilityLoad } from "./runtimeApi.js";
import { CapabilityBadge } from "./RuntimeBadges.js";
import { CAPABILITIES_UNAVAILABLE_TEXT, CAPABILITY_LABELS, summarizeCapabilities } from "./runtimeView.js";
import "./runtime.css";

export function EvidenceList({ title, evidence }: { title: string; evidence: readonly EvidenceRef[] }) {
  return (
    <details className="runtime-evidence">
      <summary>{title} ({String(evidence.length)})</summary>
      {evidence.length === 0 ? (
        <p className="muted">Không có bằng chứng đính kèm.</p>
      ) : (
        <ul>
          {evidence.map((item, index) => (
            <li key={`${item.source}-${item.eventId ?? "none"}-${String(index)}`}>
              <strong>{EVIDENCE_STATUS_LABELS[item.status]}</strong>: nguồn <code>{item.source}</code>,{" "}
              <time dateTime={item.occurredAt}>{formatDateTime(item.occurredAt)}</time>
              {item.eventId === undefined ? null : <> (sự kiện <code>{shortId(item.eventId)}</code>)</>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** start/output/stop with a text label each; `unknown` (and a failed load) is never worded as supported. */
export function CapabilityPanel({ runtimeId, load }: { runtimeId: string; load: CapabilityLoad }) {
  const headingId = `runtime-${runtimeId}-capabilities`;
  if (load.status === "error") {
    return (
      <section aria-labelledby={headingId}>
        <h4 id={headingId}>Khả năng</h4>
        <ul className="runtime-caps">
          {CAPABILITY_NAMES.map((name) => (
            <li key={name}>
              <span>{CAPABILITY_LABELS[name]}</span>
              <CapabilityBadge state="unknown" />
            </li>
          ))}
        </ul>
        <p className="notice">{CAPABILITIES_UNAVAILABLE_TEXT}</p>
      </section>
    );
  }
  const { report } = load;
  const summary = summarizeCapabilities(report);
  return (
    <section aria-labelledby={headingId}>
      <h4 id={headingId}>Khả năng</h4>
      <ul className="runtime-caps">
        {CAPABILITY_NAMES.map((name) => (
          <li key={name}>
            <span>{CAPABILITY_LABELS[name]}</span>
            <CapabilityBadge state={report.capabilities[name]} />
          </li>
        ))}
      </ul>
      <p className={summary.allSupported ? "runtime-cap-note" : "notice"}>{summary.text}</p>
      <p className="muted">
        Cập nhật khả năng: <time dateTime={report.checkedAt}>{formatDateTime(report.checkedAt)}</time>
      </p>
      <EvidenceList title="Bằng chứng khả năng" evidence={report.evidence} />
    </section>
  );
}
