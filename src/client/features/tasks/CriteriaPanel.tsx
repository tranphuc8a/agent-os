import { Alert, Button, Form, Input, Space } from "antd";
import { useState } from "react";
import type { AcceptanceCriterion, EvidenceRef, TaskDetail } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { LiveMessage, type LiveTone } from "../../ui/LiveMessage.js";
import type { TasksApi } from "./tasksApi.js";
import { CriterionBadge, EvidenceBadge } from "./TaskBadges.js";
import { SubSection } from "./TaskSections.js";
import {
  buildEvidenceInput,
  criteriaCount,
  criteriaText,
  EVIDENCE_REFERENCE_MAX_LENGTH,
  formatDateTime,
  isTerminalTask,
  USER_CLAIM_LABEL,
} from "./tasksView.js";

export const NO_CRITERIA_TEXT = "Task này chưa có tiêu chí nghiệm thu.";
export const NO_EVIDENCE_TEXT = "Chưa có bằng chứng.";
export const CLAIM_NOTICE =
  "Bằng chứng nhập từ trình duyệt chỉ là tuyên bố của người dùng (chờ xác minh) và không bao giờ làm tiêu chí thành “Đã xác minh”. Chỉ hệ thống ghi nhận (run, artifact) mới xác minh được tiêu chí.";

export function EvidenceList({ evidence }: { evidence: readonly EvidenceRef[] }) {
  if (evidence.length === 0) return <p className="ui-muted">{NO_EVIDENCE_TEXT}</p>;
  return (
    <ul className="ui-plain-list task-evidence">
      {evidence.map((item, index) => (
        <li key={`${item.source}-${item.occurredAt}-${String(index)}`} className="task-evidence__item">
          <EvidenceBadge evidence={item} />
          <span className="ui-muted task-wrap">
            nguồn <code>{item.source}</code> · <time dateTime={item.occurredAt}>{formatDateTime(item.occurredAt)}</time>
            {item.eventId === undefined ? "" : ` · tham chiếu ${item.eventId}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

type FormProps = {
  api: TasksApi;
  detail: TaskDetail;
  criterion: AcceptanceCriterion;
  onDetail: (detail: TaskDetail) => void;
  now?: () => Date;
};

/** Adds a user CLAIM to one criterion; the result always reads "chưa xác minh". */
export function EvidenceForm({ api, detail, criterion, onDetail, now = () => new Date() }: FormProps) {
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: LiveTone; text: string } | null>(null);
  const inputId = `task-evidence-ref-${criterion.acceptanceCriterionId}`;
  const messageId = `${inputId}-message`;

  async function submit(): Promise<void> {
    if (busy) return;
    const built = buildEvidenceInput(detail.task.taskId, criterion.acceptanceCriterionId, reference, now());
    if (!built.ok) {
      setMessage({ tone: "error", text: built.error });
      return;
    }
    setBusy(true);
    setMessage(null);
    const outcome = await api.addEvidence(built.value);
    setBusy(false);
    if (!outcome.result.ok) {
      const unknown = outcome.result.error.kind === "network" ? " Kết quả chưa xác định; hãy tải lại task trước khi thử lại." : "";
      setMessage({ tone: "error", text: `${outcome.result.error.message}${unknown}` });
      return;
    }
    const { downgraded } = outcome.result.data;
    setReference("");
    setMessage({
      tone: "success",
      text:
        `Đã ghi nhận một tuyên bố — chưa xác minh; tiêu chí vẫn ở trạng thái “Chưa xác minh”.` +
        (downgraded > 0 ? ` Backend đã hạ ${String(downgraded)} mục về dạng “người dùng tuyên bố”.` : ""),
    });
    onDetail(outcome.result.data.task);
  }

  return (
    <Form
      className="task-evidence-form"
      layout="vertical"
      disabled={busy}
      aria-busy={busy}
      onFinish={() => {
        void submit();
      }}
    >
      <Form.Item label="Mã tham chiếu cho tuyên bố (tùy chọn)" htmlFor={inputId}>
        <Input
          id={inputId}
          value={reference}
          maxLength={EVIDENCE_REFERENCE_MAX_LENGTH}
          aria-describedby={messageId}
          onChange={(event) => {
            setReference(event.target.value);
          }}
        />
      </Form.Item>
      <Button htmlType="submit" size="small" loading={busy}>
        {busy ? "Đang ghi…" : `Ghi nhận tuyên bố (${USER_CLAIM_LABEL})`}
      </Button>
      <LiveMessage id={messageId} tone={message?.tone ?? null} text={message?.text} />
    </Form>
  );
}

type Props = {
  api: TasksApi;
  detail: TaskDetail;
  onDetail: (detail: TaskDetail) => void;
};

export function CriteriaPanel({ api, detail, onDetail }: Props) {
  const { task, acceptanceCriteria } = detail;
  const terminal = isTerminalTask(task.lifecycle);
  return (
    <SubSection id="task-criteria-heading" title="Tiêu chí nghiệm thu">
      <p>{criteriaText(criteriaCount(acceptanceCriteria, task.taskId))}</p>
      <Alert className="ui-notice" type="warning" showIcon role="note" title={CLAIM_NOTICE} />
      {acceptanceCriteria.length === 0 ? <EmptyState description={NO_CRITERIA_TEXT} /> : null}
      <ol className="task-criteria">
        {acceptanceCriteria.map((criterion) => (
          <li key={criterion.acceptanceCriterionId} className="task-criteria__item">
            <p className="task-criteria__text task-wrap">{criterion.description}</p>
            <Space wrap size={[8, 4]}>
              <span className="task-required">{criterion.required ? "Bắt buộc" : "Không bắt buộc"}</span>
              <CriterionBadge lifecycle={criterion.lifecycle} />
              {criterion.verifiedAt === undefined ? null : (
                <span className="ui-muted">
                  xác minh lúc <time dateTime={criterion.verifiedAt}>{formatDateTime(criterion.verifiedAt)}</time>
                </span>
              )}
            </Space>
            <EvidenceList evidence={criterion.evidence} />
            {terminal || criterion.lifecycle !== "pending" ? null : (
              <EvidenceForm api={api} detail={detail} criterion={criterion} onDetail={onDetail} />
            )}
          </li>
        ))}
      </ol>
    </SubSection>
  );
}
