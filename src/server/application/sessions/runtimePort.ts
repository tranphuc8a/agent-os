import {
  SESSION_ERROR_CODES,
  type RuntimeOutputEvent,
  type RuntimeSessionHandle,
  type RuntimeStopResult,
  type StartSessionInput,
  type StopSessionInput,
} from "../../../shared/contracts/index.js";

/** The configuration of the immutable MOD-02 snapshot taken when the session started. */
export type SessionAgentSpec = {
  snapshotId: string;
  name: string;
  instructions: string;
  model?: string;
};

export type SessionStartRequest = {
  /** The design's StartSessionInput (identity, links, correlationId). */
  session: StartSessionInput;
  /**
   * Canonical working directory returned by the MOD-03 workspace guard (`check.canonicalPath` of an
   * `allow` decision) at the moment the session was accepted. It is NOT trusted to still be safe:
   * the adapter MUST re-verify it immediately before it spawns (TOCTOU contract from the Phase 1
   * workspace-guard review): open the directory with `O_NOFOLLOW`, confirm after opening that it is
   * still the same directory (`realpath`/dev+ino equal to the guarded canonical path, still inside
   * the granted root), and refuse to start (reject with SessionPortError) when it changed.
   * It is a server-internal value: it never appears in an API response or event.
   */
  cwd: string;
  /** Canonical granted workspace root (from the same guard result); `cwd` must still resolve inside it when the adapter spawns. */
  workspaceRoot?: string;
  initialPrompt?: string;
  agent?: SessionAgentSpec;
};

/** Server-internal process identity for restart recovery (MOD-16); never exposed to the browser. */
export type SessionProcessIdentity = { pid: number; startedAt: string };

export type SessionStartResult = {
  /** Proof that the runtime started; `evidence` needs at least one `verified` entry or the start is refused. */
  handle: RuntimeSessionHandle;
  /**
   * Output of this session, in order. It must end (return) when the process is gone. The supervisor
   * consumes it with back-pressure (it does not pull faster than it persists). Events carry the
   * runtime's `eventId` (unique per session); `sequence`, when present, must increase.
   */
  output: AsyncIterable<RuntimeOutputEvent>;
  process?: SessionProcessIdentity;
};

/**
 * What MOD-05 needs from a runtime for live sessions (design: RuntimeAdapter.startSession /
 * streamOutput / stopSession, in one call so the handle and its stream cannot be separated).
 * Implementations: the real adapters (B3b) and FakeSessionRuntime (tests). Contract:
 * - `start` rejects (never resolves with a fake handle) when the runtime did not start; a
 *   `SessionPortError` carries a stable code, any other error becomes SESSION_START_FAILED.
 * - `send` delivers one message to a session waiting for input; it rejects when delivery is not possible.
 * - `stop` resolves with the runtime's own stop evidence; `stopped` only with verified evidence that the
 *   process tree is gone, `failed` when it could not be stopped, `unknown` when that cannot be told.
 *   It must be safe to call after the process already exited.
 * - No method may spawn anything other than the runtime CLI chosen by the backend (no shell fallback).
 */
export interface SessionRuntimePort {
  /** Set by a port that cannot start anything right now; the start command is then refused before it writes. */
  readonly unavailable?: { code: string; message: string };
  start(request: SessionStartRequest): Promise<SessionStartResult>;
  send(handle: RuntimeSessionHandle, text: string): Promise<void>;
  stop(input: StopSessionInput): Promise<RuntimeStopResult>;
  /** Stops whatever this port still runs (backend shutdown, after the supervisor's own stops). Must not throw. */
  shutdown?(): Promise<void>;
  /** Last resort inside `process.on("exit")`: SIGKILL every process group this port still runs. Synchronous; must not throw. */
  killAllSync?(): void;
}

/** A port failure with a stable, user-presentable code (SESSION_*); the message is shown, so keep it generic. */
export class SessionPortError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SessionPortError";
  }
}

const UNAVAILABLE_MESSAGE = "Chưa có bộ điều khiển runtime cho phiên làm việc trong bản này.";

/** Default until the real adapters (B3b) are wired: every start is refused, nothing is ever spawned. */
export const unavailableSessionRuntime: SessionRuntimePort = {
  unavailable: { code: SESSION_ERROR_CODES.runtimeNotReady, message: UNAVAILABLE_MESSAGE },
  start: () => Promise.reject(new SessionPortError(SESSION_ERROR_CODES.runtimeNotReady, UNAVAILABLE_MESSAGE)),
  send: () => Promise.reject(new SessionPortError(SESSION_ERROR_CODES.resumeUnavailable, UNAVAILABLE_MESSAGE)),
  stop: (input) =>
    Promise.resolve({
      handle: input.handle,
      lifecycle: "unknown",
      evidence: [],
    }),
};
