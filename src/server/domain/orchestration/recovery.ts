import { SESSION_ERROR_CODES, type RunRecovery, type RunRecoveryReason } from "../../../shared/contracts/index.js";
import { isUnsettled, type OpenControl } from "./controls.js";

/** Why the scheduler dispatches nothing new for a run on its own. */
export type DispatchHold =
  /** A pause, resume or stop of the run has no verdict yet. Nothing is dispatched, not even a confirmed retry. */
  | "control_unsettled"
  /** An attempt lost its session when the backend restarted: its process may still run. Only a retry the user confirmed goes on. */
  | "lost_on_restart"
  /** The startup recovery pass is settling what the restart left; it only follows evidence. */
  | "recovery";

type AttemptLike = { state: string; reasonCode?: string | undefined };

/** The session of this attempt could not be verified after a restart (MOD-05 failed it with that code): the process may still run. */
export const isLostOnRestart = (attempt: AttemptLike | undefined): boolean =>
  attempt !== undefined && attempt.state === "failed" && attempt.reasonCode === SESSION_ERROR_CODES.backendRestarted;

type NodeLike = { attempt?: AttemptLike | undefined; retryAuthorized?: boolean | undefined };

/**
 * The reason a run is not given new work by the scheduler (WO-016 recovery): a control without a verdict, or a node whose
 * attempt has an unknown fate because of a restart and whose retry the user has not confirmed. The hold is derived from
 * stored facts at every step, so it survives any number of restarts and needs no state of its own.
 */
export function dispatchHoldOf(latestControl: Pick<OpenControl, "outcome"> | undefined, nodes: readonly NodeLike[]): DispatchHold | undefined {
  if (isUnsettled(latestControl)) return "control_unsettled";
  if (nodes.some((node) => isLostOnRestart(node.attempt) && node.retryAuthorized !== true)) return "lost_on_restart";
  return undefined;
}

/** Whether a node may be dispatched while a hold is in force: only a retry the user confirmed, and only under the restart hold. */
export const holdAllows = (hold: DispatchHold | undefined, node: { retryAuthorized?: boolean | undefined }): boolean =>
  hold === undefined || (hold === "lost_on_restart" && node.retryAuthorized === true);

const LABELS: Readonly<Record<RunRecoveryReason, string>> = {
  session_lost_on_restart: "Phiên của một lần chạy không còn xác minh được sau khi hệ thống khởi động lại; tiến trình có thể vẫn đang chạy",
  control_unsettled: "Một điều khiển của run (tạm dừng, tiếp tục hoặc dừng) chưa có kết quả được xác minh; hệ thống không giao việc mới",
  stop_unverified: "Run đã dừng nhưng chưa có bằng chứng rằng tiến trình đã dừng",
  abandoned_unverified: "Người dùng đã xác nhận bỏ qua; chưa xác minh tiến trình đã dừng",
  earlier_process_unverified: "Một run trước đây của task này đã bị bỏ qua mà chưa xác minh tiến trình đã dừng; tiến trình đó có thể vẫn đang chạy trên cùng công việc",
};

export type RecoveryFacts = {
  /** Nodes with the latest attempt (the key and its number are what the view shows). */
  nodes: readonly { key: string; retryAuthorized?: boolean | undefined; attempt?: (AttemptLike & { attemptNumber: number }) | undefined }[];
  hold: DispatchHold | undefined;
  /** The user recorded `workflow.run.abandon` for the run. */
  abandoned: boolean;
  /** The run has a stop control of any outcome (asked, or time limit). */
  hasStop: boolean;
  /** Keys of the nodes whose task had an earlier run abandoned with a process never proven stopped. */
  earlierProcessUnverified?: readonly string[];
  /** When the abandonment becomes available (see `abandonableAtMs`); absent when it cannot be. */
  abandonableAt?: string | undefined;
};

/**
 * The `recovery` part of a run's view. `processStopUnverified` is true when nothing proves the process of the run's work
 * stopped: the user abandoned the run, or a stop was asked and an attempt had been lost on a restart (its session was
 * marked ended by MOD-05 without proof that the process was).
 */
export function recoveryOf(facts: RecoveryFacts): RunRecovery {
  const lost = facts.nodes.flatMap((node) =>
    isLostOnRestart(node.attempt) && node.attempt !== undefined ? [{ nodeKey: node.key, attemptNumber: node.attempt.attemptNumber }] : [],
  );
  const processStopUnverified = facts.abandoned || (facts.hasStop && lost.length > 0);
  const codes: RunRecoveryReason[] = [];
  if (lost.length > 0) codes.push("session_lost_on_restart");
  if (facts.hold === "control_unsettled") codes.push("control_unsettled");
  if (processStopUnverified && !facts.abandoned) codes.push("stop_unverified");
  if (facts.abandoned) codes.push("abandoned_unverified");
  const earlier = facts.earlierProcessUnverified ?? [];
  if (earlier.length > 0) codes.push("earlier_process_unverified");
  return {
    reasons: codes.map((code) => ({ code, label: LABELS[code] })),
    lostOnRestart: lost,
    dispatchHeld: facts.hold !== undefined,
    abandoned: facts.abandoned,
    earlierProcessUnverified: [...earlier],
    processStopUnverified,
    ...(facts.abandonableAt === undefined ? {} : { abandonableAt: facts.abandonableAt }),
  };
}
