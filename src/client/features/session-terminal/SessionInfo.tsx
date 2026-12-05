import { Descriptions } from "antd";
import type { Session } from "../../../shared/contracts/index.js";
import type { References } from "./referenceData.js";
import { AgentRef, ProjectRef, RuntimeText, TaskRef } from "./SessionLinks.js";
import { describeFailureCode, describeLifecycle, formatTime } from "./sessionsView.js";
import "./session-terminal.css";

function Time({ iso }: { iso: string | undefined }) {
  return iso === undefined ? <span className="ui-muted">Chưa có</span> : <time dateTime={iso}>{formatTime(iso)}</time>;
}

export function EvidenceList({ session }: { session: Pick<Session, "evidence"> }) {
  if (session.evidence.length === 0) return <span className="ui-muted">Chưa có bằng chứng ghi nhận.</span>;
  return (
    <details>
      <summary>Bằng chứng trạng thái ({session.evidence.length})</summary>
      <ul className="st-evidence">
        {session.evidence.map((item, index) => (
          <li key={`${item.source}-${item.eventId ?? index}`}>
            <span className="st-code">{item.source}</span> · <time dateTime={item.occurredAt}>{formatTime(item.occurredAt)}</time> ·{" "}
            {item.status === "verified" ? "đã xác minh" : item.status === "unknown" ? "chưa xác minh" : item.status}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Facts of a session; the lifecycle text explains what it means and what is possible, from the owner's state only. */
export function SessionInfo({ session, refs }: { session: Session; refs: References }) {
  const failure = describeFailureCode(session.failureCode);
  return (
    <Descriptions
      size="small"
      column={{ xs: 1, sm: 2, lg: 3 }}
      items={[
        { key: "runtime", label: "Runtime", children: <RuntimeText session={session} refs={refs} /> },
        { key: "project", label: "Project", children: <ProjectRef session={session} refs={refs} /> },
        { key: "task", label: "Task", children: <TaskRef session={session} refs={refs} /> },
        { key: "agent", label: "Agent", children: <AgentRef session={session} refs={refs} /> },
        { key: "created", label: "Tạo lúc", children: <Time iso={session.createdAt} /> },
        { key: "activity", label: "Hoạt động gần nhất", children: <Time iso={session.lastActivityAt} /> },
        { key: "id", label: "Mã phiên", children: <span className="st-code">{session.sessionId}</span> },
        ...(failure === undefined
          ? []
          : [{ key: "failure", label: "Lý do lỗi", span: { xs: 1, sm: 2, lg: 3 }, children: failure }]),
        { key: "meaning", label: "Ý nghĩa trạng thái", span: { xs: 1, sm: 2, lg: 3 }, children: describeLifecycle(session.lifecycle).description },
        { key: "evidence", label: "Bằng chứng", span: { xs: 1, sm: 2, lg: 3 }, children: <EvidenceList session={session} /> },
      ]}
    />
  );
}
