import { Alert } from "antd";
import type { ReactNode } from "react";

export type LiveTone = "success" | "error" | "info" | "warning";

export type LiveMessageProps = {
  /** DOM id, used as a focus target after a command or a failed submit. */
  id?: string;
  focusable?: boolean;
  /** `null` keeps the (empty) live region mounted so the next message is announced. */
  tone: LiveTone | null;
  text?: ReactNode;
  action?: ReactNode;
};

/**
 * Always-mounted live region for command results: `alert` for errors, polite `status` otherwise.
 * The inner antd Alert drops its own role so the message is announced once, by the wrapper.
 */
export function LiveMessage({ id, focusable = false, tone, text, action }: LiveMessageProps) {
  const role = tone === "error" ? "alert" : "status";
  return (
    <div
      {...(id === undefined ? {} : { id })}
      {...(focusable ? { tabIndex: -1 } : {})}
      role={role}
      {...(role === "status" ? { "aria-live": "polite" as const } : {})}
      aria-atomic="true"
      className="ui-live"
    >
      {tone === null ? null : <Alert type={tone} showIcon role="none" title={text} {...(action === undefined ? {} : { action })} />}
    </div>
  );
}
