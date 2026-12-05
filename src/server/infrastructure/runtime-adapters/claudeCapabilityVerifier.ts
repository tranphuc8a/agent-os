import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CapabilityObservation,
  CapabilityVerifier,
  VerificationObservation,
} from "../../application/runtime/capabilityVerifier.js";
import { NOT_OBSERVED } from "../../application/runtime/capabilityVerifier.js";
import { nodeExecutableFs, type ExecutableFs } from "../filesystem/executableInspector.js";
import type { StopCoverage, StopOptions, TreeControl } from "../process/index.js";
import type { InitObservation } from "./claudeTurnMachine.js";
import {
  CLAUDE_INIT_EVIDENCE_SOURCE,
  ClaudeSessionRuntime,
} from "./claudeSessionRuntime.js";

/** Fixed by the backend: nothing in the verification session comes from the browser. */
export const VERIFY_PROMPT = "Reply with the single word OK";
export const VERIFY_MODEL = "haiku";
export const VERIFY_MAX_BUDGET_USD = 0.05;
export const VERIFY_TOTAL_TIMEOUT_MS = 90_000;
export const VERIFY_INIT_TIMEOUT_MS = 45_000;
const TEMP_DIR_PREFIX = "agent-os-verify-";

export type ClaudeCapabilityVerifierOptions = {
  platform?: NodeJS.Platform;
  files?: ExecutableFs;
  env?: NodeJS.ProcessEnv;
  /** Parent of the throw-away working directory; defaults to the OS temp directory. */
  tempRoot?: string;
  totalTimeoutMs?: number;
  initTimeoutMs?: number;
  stop?: StopOptions;
  /** Tests only: process-tree control used when the verification session is stopped. */
  treeControl?: TreeControl;
};

/**
 * `stop` may be recorded as observed only when a live process group was really stopped: a tree that was
 * already gone when the stop ran shows nothing, and one with survivors was not stopped.
 */
export function stopShowsLiveStop(info: { alreadyGone: boolean; confirmedDead: boolean }): boolean {
  return !info.alreadyGone && info.confirmedDead;
}

/**
 * Verifies start/output/stop of Claude Code through the production path (ClaudeSessionRuntime): one
 * `haiku` session, budget-capped, with a fixed prompt, in a fresh directory under the OS temp dir
 * (never a project workspace; removed afterwards). Each capability is reported only when observed:
 * start = process spawned and `system/init` received; output = an assistant text arrived; stop = the
 * live process group (and, on Linux, the descendants found before the signals) was stopped and a probe
 * found nothing alive in that coverage.
 */
export function createClaudeCapabilityVerifier(options: ClaudeCapabilityVerifierOptions = {}): CapabilityVerifier {
  const active = new Set<ClaudeSessionRuntime>();
  const totalTimeoutMs = options.totalTimeoutMs ?? VERIFY_TOTAL_TIMEOUT_MS;

  const verifyOnce = async (executablePath: string, expectedIdentity: string): Promise<VerificationObservation> => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), TEMP_DIR_PREFIX)));
    let costUsd: number | undefined;
    let init: InitObservation | undefined;
    let stoppedWhileAlive = false;
    const stopInfo: { coverage: StopCoverage } = { coverage: "process_group" };
    const runtime = new ClaudeSessionRuntime({
      resolveRuntime: () => ({ executablePath, identity: expectedIdentity }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      files: options.files ?? nodeExecutableFs,
      ...(options.env === undefined ? {} : { env: options.env }),
      isolation: "safe-mode",
      permissionMode: "dontAsk",
      model: VERIFY_MODEL,
      maxBudgetUsd: VERIFY_MAX_BUDGET_USD,
      maxConcurrent: 1,
      initTimeoutMs: options.initTimeoutMs ?? VERIFY_INIT_TIMEOUT_MS,
      ...(options.stop === undefined ? {} : { stop: options.stop }),
      ...(options.treeControl === undefined ? {} : { treeControl: options.treeControl }),
      observer: {
        onInit: (_sessionId, info) => {
          init = info;
        },
        onResult: (_sessionId, info) => {
          if (info.totalCostUsd !== undefined) costUsd = info.totalCostUsd;
        },
        onStop: (_sessionId, info) => {
          stopInfo.coverage = info.coverage;
          if (stopShowsLiveStop(info)) stoppedWhileAlive = true;
        },
      },
    });
    active.add(runtime);
    const correlationId = randomUUID();
    try {
      const deadline = Date.now() + totalTimeoutMs;
      let started;
      try {
        started = await runtime.start({
          session: { sessionId: randomUUID(), runtimeId: "verification", correlationId },
          cwd: directory,
          workspaceRoot: directory,
          initialPrompt: VERIFY_PROMPT,
        });
      } catch {
        return { ...NOT_OBSERVED, ...(costUsd === undefined ? {} : { costUsd }) };
      }
      const { handle } = started;
      const observations: Record<"start" | "output" | "stop", CapabilityObservation> = {
        start: { observed: false },
        output: { observed: false },
        stop: { observed: false },
      };
      if (handle.evidence.some((ref) => ref.source === CLAUDE_INIT_EVIDENCE_SOURCE && ref.status === "verified")) {
        const version = init?.runtimeVersion === undefined ? "" : ` ${init.runtimeVersion}`;
        const model = init?.model === undefined ? "" : `, mô hình ${init.model}`;
        observations.start = {
          observed: true,
          observedAt: new Date().toISOString(),
          note: `Backend khởi động tiến trình Claude Code${version} và nhận sự kiện system/init đầu tiên${model}.`,
        };
      }

      const abort = setTimeout(() => {
        void runtime.stop({ handle, reason: "runtime_error", correlationId });
      }, Math.max(0, deadline - Date.now()));
      const iterator = started.output[Symbol.asyncIterator]();
      let turnSettled = false;
      let streamEnded = false;
      try {
        for (;;) {
          const next = await iterator.next();
          if (next.done === true) {
            streamEnded = true;
            break;
          }
          const event = next.value;
          if (event.outputType === "stdout" && !observations.output.observed) {
            observations.output = {
              observed: true,
              observedAt: event.occurredAt,
              note: "Nhận được văn bản đầu tiên của trợ lý qua luồng stream-json.",
            };
          }
          if (event.outputType === "state" && event.payload.state === "waiting") {
            turnSettled = true;
            break;
          }
          if (event.outputType === "state" && event.payload.state === "failed") break;
        }
        if (turnSettled && !streamEnded) {
          const stopped = await runtime.stop({ handle, reason: "run_stop", correlationId });
          if (
            stoppedWhileAlive &&
            stopped.lifecycle === "stopped" &&
            stopped.evidence.some((ref) => ref.status === "verified")
          ) {
            observations.stop = {
              observed: true,
              observedAt: stopped.stoppedAt ?? new Date().toISOString(),
              note:
                stopInfo.coverage === "process_group_and_descendants"
                  ? "Dừng nhóm tiến trình đang chạy cùng các tiến trình con cháu tìm thấy; thăm dò sau đó không thấy tiến trình nào còn sống trong phạm vi đó."
                  : "Dừng nhóm tiến trình đang chạy; thăm dò sau đó không thấy tiến trình nào còn sống trong nhóm (không dò tiến trình con cháu đã rời nhóm).",
            };
          }
        }
      } finally {
        clearTimeout(abort);
        await runtime.stop({ handle, reason: "runtime_error", correlationId }).catch(() => undefined);
        await iterator.return?.();
      }
      return { capabilities: observations, ...(costUsd === undefined ? {} : { costUsd }) };
    } finally {
      await runtime.shutdown();
      active.delete(runtime);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };

  return {
    verify: ({ executablePath, expectedIdentity }) => verifyOnce(executablePath, expectedIdentity),
    shutdown: async () => {
      await Promise.allSettled([...active].map((runtime) => runtime.shutdown()));
    },
    killAllSync: () => {
      for (const runtime of active) runtime.killAllSync();
    },
  };
}
