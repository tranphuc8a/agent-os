import type { RunnerSnapshot } from "../runtime/commandRunner.js";

/**
 * Result of the user's last command, in two always-mounted live regions: progress/success is polite,
 * a failure is an alert. Output lines are never announced; only this and the lifecycle tag are.
 */
export function CommandAnnouncement({ announcement }: { announcement: RunnerSnapshot["announcement"] }) {
  const polite = announcement?.tone === "error" ? "" : (announcement?.text ?? "");
  const alert = announcement?.tone === "error" ? announcement.text : "";
  return (
    <div className="st-live">
      <p role="status" aria-live="polite" aria-atomic="true" className={polite === "" ? "ui-sr-only" : "ui-muted"}>
        {polite}
      </p>
      <p role="alert" className={alert === "" ? "ui-sr-only" : "st-live__error"}>
        {alert}
      </p>
    </div>
  );
}
