import { Button } from "antd";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Session } from "../../../shared/contracts/index.js";
import type { References } from "./referenceData.js";
import { AGENTS_LINK, projectLink, taskLink } from "./sessionLinks.js";

/** An antd button that is a real link (keyboard and middle-click work) but navigates inside the router. */
export function LinkButton({ to, children, type = "default" }: { to: string; children: ReactNode; type?: "default" | "primary" }) {
  const navigate = useNavigate();
  return (
    <Button
      type={type}
      href={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        void navigate(to);
      }}
    >
      {children}
    </Button>
  );
}

export const EMPTY_LINK_TEXT = "Không liên kết";

export function RuntimeText({ session, refs }: { session: Pick<Session, "runtimeId">; refs: References }) {
  return <span className="st-ref">{refs.runtime(session.runtimeId).label}</span>;
}

export function ProjectRef({ session, refs }: { session: Pick<Session, "projectId">; refs: References }) {
  if (session.projectId === undefined) return <span className="ui-muted">{EMPTY_LINK_TEXT}</span>;
  return (
    <Link className="st-ref" to={projectLink(session.projectId)}>
      {refs.project(session.projectId).label}
    </Link>
  );
}

export function TaskRef({ session, refs }: { session: Pick<Session, "projectId" | "taskId">; refs: References }) {
  if (session.taskId === undefined) return <span className="ui-muted">{EMPTY_LINK_TEXT}</span>;
  const label = refs.task(session.taskId).label;
  if (session.projectId === undefined) return <span className="st-ref">{label}</span>;
  return (
    <Link className="st-ref" to={taskLink(session.projectId, session.taskId)}>
      {label}
    </Link>
  );
}

export function AgentRef({ session, refs }: { session: Pick<Session, "agentId">; refs: References }) {
  if (session.agentId === undefined) return <span className="ui-muted">{EMPTY_LINK_TEXT}</span>;
  return (
    <Link className="st-ref" to={AGENTS_LINK}>
      {refs.agent(session.agentId).label}
    </Link>
  );
}
