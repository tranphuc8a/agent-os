import type { ApiClientError, ClientResult } from "../../api/client.js";
import { newCommandIds, type CommandIds, type CommandOutcome } from "./runtimeApi.js";
import { describeError, UNKNOWN_OUTCOME_TEXT } from "./runtimeView.js";

/** `key` is the command that produced the message, so a page can show it next to the thing it concerns. */
export type Announcement = { tone: "progress" | "ok" | "error"; text: string; key: string };

export type RunnerSnapshot = {
  /** Keys of the commands currently in flight (button state is derived from these). */
  busy: ReadonlySet<string>;
  announcement: Announcement | null;
};

export type CommandSpec<T> = {
  /** Identity of the intent, payload included: guards double clicks and keeps the ids stable. */
  key: string;
  progress: string;
  call: (ids: CommandIds) => Promise<CommandOutcome<T>>;
  success: (data: T) => string;
  /** Start of the failure announcement, e.g. "Không thể kiểm tra Claude Code". */
  failure: string;
  /** Full failure text for errors the caller reports elsewhere (e.g. next to a form field). */
  describeFailure?: (error: ApiClientError) => string | undefined;
};

export type CommandRunner = {
  /** Resolves to the result, or `undefined` when an identical command is already running. */
  run<T>(spec: CommandSpec<T>): Promise<ClientResult<T> | undefined>;
  getSnapshot: () => RunnerSnapshot;
  subscribe: (listener: () => void) => () => void;
};

export const INITIAL_RUNNER_SNAPSHOT: RunnerSnapshot = { busy: new Set(), announcement: null };

/**
 * Framework-free owner of command state. Only `ApiResult.ok === true` is announced as success.
 * A reply that never arrived (network/timeout) leaves the outcome unknown: the ids are kept so the
 * next identical run re-sends the SAME commandId and the backend replays the stored result.
 */
export function createCommandRunner(newIds: () => CommandIds = () => newCommandIds()): CommandRunner {
  const listeners = new Set<() => void>();
  const pendingIds = new Map<string, CommandIds>();
  let snapshot = INITIAL_RUNNER_SNAPSHOT;

  function update(next: Partial<RunnerSnapshot>): void {
    snapshot = { ...snapshot, ...next };
    for (const listener of [...listeners]) listener();
  }

  const withBusy = (key: string, active: boolean): ReadonlySet<string> => {
    const next = new Set(snapshot.busy);
    if (active) next.add(key);
    else next.delete(key);
    return next;
  };

  return {
    async run<T>(spec: CommandSpec<T>): Promise<ClientResult<T> | undefined> {
      if (snapshot.busy.has(spec.key)) return undefined;
      const ids = pendingIds.get(spec.key) ?? newIds();
      update({ busy: withBusy(spec.key, true), announcement: { tone: "progress", text: spec.progress, key: spec.key } });
      let outcome: CommandOutcome<T>;
      try {
        outcome = await spec.call(ids);
      } catch {
        pendingIds.set(spec.key, ids);
        update({
          busy: withBusy(spec.key, false),
          announcement: { tone: "error", text: `${spec.failure}. ${UNKNOWN_OUTCOME_TEXT}`, key: spec.key },
        });
        return undefined;
      }
      const { result } = outcome;
      if (result.ok) {
        pendingIds.delete(spec.key);
        update({ busy: withBusy(spec.key, false), announcement: { tone: "ok", text: spec.success(result.data), key: spec.key } });
        return result;
      }
      const unknownOutcome = result.error.kind === "network";
      if (unknownOutcome) pendingIds.set(spec.key, ids);
      else pendingIds.delete(spec.key);
      const text =
        spec.describeFailure?.(result.error) ??
        `${spec.failure}: ${describeError(result.error)}${unknownOutcome ? ` ${UNKNOWN_OUTCOME_TEXT}` : ""}`;
      update({ busy: withBusy(spec.key, false), announcement: { tone: "error", text, key: spec.key } });
      return result;
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
