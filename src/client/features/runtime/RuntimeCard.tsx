import { SafetyCertificateOutlined, SyncOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Descriptions, Space } from "antd";
import type { RuntimeDescriptor } from "../../../shared/contracts/index.js";
import { LiveMessage, type LiveTone } from "../../ui/LiveMessage.js";
import { formatDateTime, shortId } from "../agents/agentsView.js";
import type { Announcement } from "./commandRunner.js";
import type { CapabilityLoad } from "./runtimeApi.js";
import { CapabilityPanel, EvidenceList } from "./CapabilityPanel.js";
import { RuntimeLifecycleBadge } from "./RuntimeBadges.js";
import { describeLifecycle, describeReason, KIND_LABELS, sourceLabel } from "./runtimeView.js";
import { VERIFY_BUSY_TEXT, VERIFY_BUTTON_LABEL, verifyAvailability, verifyButtonId } from "./verifyFlow.js";

export const NO_PATH_TEXT = "Chưa có (chưa tìm thấy tệp thực thi)";
export const NO_VERSION_TEXT = "Chưa xác định";

export function ReasonBlock({ runtime }: { runtime: RuntimeDescriptor }) {
  if (runtime.lifecycle === "ready" || runtime.reason === undefined) return null;
  const reason = describeReason(runtime.reason);
  return (
    <Alert
      className="runtime-reason"
      type="warning"
      showIcon
      role="note"
      title="Runtime chưa sẵn sàng"
      description={
        <>
          <p>
            <strong>Lý do:</strong> {reason.message} <span className="ui-muted">(mã <code>{reason.code}</code>)</span>
          </p>
          <p>
            <strong>Bước tiếp theo:</strong> {reason.nextAction}
          </p>
        </>
      }
    />
  );
}

const MESSAGE_TONES: Readonly<Record<Announcement["tone"], LiveTone>> = { progress: "info", ok: "success", error: "error" };

type VerifyAreaProps = {
  runtime: RuntimeDescriptor;
  verifying: boolean;
  inactive: boolean;
  message: Announcement | null | undefined;
  onVerify: (runtime: RuntimeDescriptor) => void;
};

/** The verify entry of a card: a button for a verifiable Claude Code runtime, otherwise the reason in words. */
export function VerifyArea({ runtime, verifying, inactive, message, onVerify }: VerifyAreaProps) {
  const availability = verifyAvailability(runtime);
  if (availability.kind === "no_verifier") return <p className="ui-muted runtime-verify-note">{availability.text}</p>;
  if (availability.kind === "blocked") return <p className="ui-muted runtime-verify-note">{availability.reason}</p>;
  const result = message === null || message === undefined || message.tone === "progress" ? null : message;
  return (
    <div className="runtime-verify">
      <Button
        id={verifyButtonId(runtime.runtimeId)}
        icon={<SafetyCertificateOutlined aria-hidden />}
        loading={verifying}
        aria-disabled={inactive}
        aria-label={`${verifying ? "Đang kiểm chứng" : VERIFY_BUTTON_LABEL} ${runtime.name} (mã ${shortId(runtime.runtimeId)})`}
        onClick={() => {
          if (!inactive) onVerify(runtime);
        }}
      >
        {verifying ? "Đang kiểm chứng…" : VERIFY_BUTTON_LABEL}
      </Button>
      {verifying ? (
        <Alert className="runtime-verify__progress" type="info" showIcon icon={<SyncOutlined spin aria-hidden />} role="status" title={VERIFY_BUSY_TEXT} />
      ) : null}
      <LiveMessage tone={result === null ? null : MESSAGE_TONES[result.tone]} text={result?.text} />
    </div>
  );
}

type RuntimeCardProps = {
  runtime: RuntimeDescriptor;
  capabilities: CapabilityLoad;
  probing: boolean;
  blocked: boolean;
  verifying: boolean;
  /** Last verification message of this runtime (kept on the card, where the user clicked). */
  verifyMessage?: Announcement | null;
  onProbe: (runtime: RuntimeDescriptor) => void;
  onVerify: (runtime: RuntimeDescriptor) => void;
};

export function RuntimeCard({ runtime, capabilities, probing, blocked, verifying, verifyMessage, onProbe, onVerify }: RuntimeCardProps) {
  const headingId = `runtime-${runtime.runtimeId}-heading`;
  const view = describeLifecycle(runtime.lifecycle);
  const inactive = probing || blocked || verifying;
  return (
    <article aria-labelledby={headingId} className="runtime-card">
      <Card
        size="small"
        title={
          <div className="runtime-card__header">
            <h3 id={headingId} className="runtime-card__title">{runtime.name}</h3>
            <RuntimeLifecycleBadge lifecycle={runtime.lifecycle} />
            <span className="ui-muted runtime-card__id">Mã {shortId(runtime.runtimeId)}</span>
          </div>
        }
      >
        <p className="runtime-card__desc">{view.description}</p>
        <ReasonBlock runtime={runtime} />
        <Descriptions
          size="small"
          bordered
          column={{ xs: 1, md: 2 }}
          className="runtime-facts"
          items={[
            { key: "kind", label: "Loại", children: KIND_LABELS[runtime.kind] },
            { key: "source", label: "Nguồn", children: sourceLabel(runtime.source) },
            { key: "version", label: "Phiên bản", children: runtime.installedVersion ?? NO_VERSION_TEXT },
            {
              key: "checked",
              label: "Kiểm tra gần nhất",
              children: <time dateTime={runtime.checkedAt}>{formatDateTime(runtime.checkedAt)}</time>,
            },
            {
              key: "path",
              label: "Đường dẫn thực thi",
              span: "filled",
              children: runtime.executablePath === undefined ? NO_PATH_TEXT : <code className="runtime-path">{runtime.executablePath}</code>,
            },
          ]}
        />
        <CapabilityPanel runtimeId={runtime.runtimeId} load={capabilities} />
        <EvidenceList title="Bằng chứng trạng thái" evidence={runtime.evidence} />
        <Space wrap size={[8, 8]} className="runtime-card__actions">
          <Button
            loading={probing}
            aria-disabled={inactive}
            aria-label={`${probing ? "Đang kiểm tra" : "Kiểm tra"} ${runtime.name} (mã ${shortId(runtime.runtimeId)})`}
            onClick={() => {
              if (!inactive) onProbe(runtime);
            }}
          >
            {probing ? "Đang kiểm tra…" : "Kiểm tra"}
          </Button>
        </Space>
        <VerifyArea runtime={runtime} verifying={verifying} inactive={inactive} message={verifyMessage} onVerify={onVerify} />
      </Card>
    </article>
  );
}
