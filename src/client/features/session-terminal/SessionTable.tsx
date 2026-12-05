import type { TableProps } from "antd";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Session } from "../../../shared/contracts/index.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { LifecycleTag } from "./LifecycleTag.js";
import type { References } from "./referenceData.js";
import { AgentRef, ProjectRef, RuntimeText, TaskRef } from "./SessionLinks.js";
import { activityTime, formatTime, sessionDetailPath, sessionTitle, shortId } from "./sessionsView.js";
import "./session-terminal.css";

function Activity({ session }: { session: Session }) {
  const at = activityTime(session);
  return <time dateTime={at}>{formatTime(at)}</time>;
}

function NameCell({ session }: { session: Session }) {
  return (
    <>
      <Link className="st-name" to={sessionDetailPath(session.sessionId)}>
        {sessionTitle(session)}
      </Link>
      <span className="st-id">Mã {shortId(session.sessionId)}</span>
    </>
  );
}

export function sessionColumns(refs: References): NonNullable<TableProps<Session>["columns"]> {
  return [
    { title: "Phiên", key: "name", render: (_value: unknown, session: Session) => <NameCell session={session} /> },
    { title: "Trạng thái", key: "lifecycle", render: (_value: unknown, session: Session) => <LifecycleTag lifecycle={session.lifecycle} /> },
    { title: "Runtime", key: "runtime", render: (_value: unknown, session: Session) => <RuntimeText session={session} refs={refs} /> },
    { title: "Project", key: "project", render: (_value: unknown, session: Session) => <ProjectRef session={session} refs={refs} /> },
    { title: "Task", key: "task", responsive: ["lg"], render: (_value: unknown, session: Session) => <TaskRef session={session} refs={refs} /> },
    { title: "Agent", key: "agent", responsive: ["lg"], render: (_value: unknown, session: Session) => <AgentRef session={session} refs={refs} /> },
    { title: "Hoạt động gần nhất", key: "activity", render: (_value: unknown, session: Session) => <Activity session={session} /> },
  ];
}

export function SessionCard({ session, refs }: { session: Session; refs: References }) {
  return (
    <article aria-label={sessionTitle(session)}>
      <div className="st-card__head">
        <NameCell session={session} />
        <LifecycleTag lifecycle={session.lifecycle} />
      </div>
      <dl className="st-facts">
        <dt>Runtime</dt>
        <dd><RuntimeText session={session} refs={refs} /></dd>
        <dt>Project</dt>
        <dd><ProjectRef session={session} refs={refs} /></dd>
        <dt>Task</dt>
        <dd><TaskRef session={session} refs={refs} /></dd>
        <dt>Agent</dt>
        <dd><AgentRef session={session} refs={refs} /></dd>
        <dt>Hoạt động</dt>
        <dd><Activity session={session} /></dd>
      </dl>
    </article>
  );
}

export function SessionTable({
  sessions,
  refs,
  empty,
}: {
  sessions: readonly Session[];
  refs: References;
  empty: ReactNode;
}) {
  return (
    <ResponsiveTable<Session>
      label="Danh sách phiên làm việc"
      rows={sessions}
      rowKey={(session) => session.sessionId}
      columns={sessionColumns(refs)}
      renderCard={(session) => <SessionCard session={session} refs={refs} />}
      empty={empty}
    />
  );
}
