import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  RUNTIME_ERROR_CODES,
  SESSION_ERROR_CODES,
  type RuntimeOutputEvent,
  type RuntimeSessionHandle,
  type RuntimeStopResult,
  type StopSessionInput,
} from "../../../shared/contracts/index.js";
import { validateExecutable, validatePinnedExecutable } from "../../application/runtime/pathCheck.js";
import {
  SessionPortError,
  type SessionRuntimePort,
  type SessionStartRequest,
  type SessionStartResult,
} from "../../application/sessions/runtimePort.js";
import { nodeExecutableFs, type ExecutableFs } from "../filesystem/executableInspector.js";
import { verifyWorkingDirectory, type WorkingDirectoryProblem } from "../filesystem/workingDirectory.js";
import {
  buildClaudeHeadlessArgs,
  buildRuntimeEnv,
  ClaudeArgsError,
  createClaudeStreamParser,
  encodeUserMessage,
  ProcessSpawnError,
  spawnProcess,
  type ClaudeIsolation,
  type ClaudePermissionMode,
  type ClaudeStreamParser,
  type NormalizedRuntimeEvent,
  type OutputLine,
  type ProcessHandle,
  type StopCoverage,
  type StopEvidence,
  type StopOptions,
  type StopReason,
  type TreeControl,
} from "../process/index.js";
import { AsyncQueue } from "./asyncQueue.js";
import { stopEvidenceRef, stopLifecycleOf } from "./stopEvidence.js";
import {
  ClaudeTurnMachine,
  initObservationOf,
  type InitObservation,
  type OutputDraft,
  type ResultObservation,
} from "./claudeTurnMachine.js";

export const MAX_CONCURRENT_CLAUDE_SESSIONS = 4;
export const CLAUDE_INIT_TIMEOUT_MS = 30_000;

/**
 * stream-json lines are small (one event; text is capped at 64 KiB when read). A longer line is cut and read
 * as `line_truncated`: 256 KiB keeps one hostile line from costing the event loop a megabyte of parsing and still
 * fits any real assistant message.
 */
export const CLAUDE_MAX_LINE_BYTES = 256 * 1024;
/** CPU slice after which line processing hands the event loop back (`setImmediate`). */
const MAX_SLICE_MS = 20;

const MAX_BUFFERED_PRE_INIT_EVENTS = 50;
const MAX_REMEMBERED_STOPS = 200;
const EXIT_WAIT_AFTER_CLOSED_STREAMS_MS = 5000;
const DEFAULT_SHUTDOWN_STOP: StopOptions = { graceMs: 1500, verifyTimeoutMs: 3000 };
const SHUTDOWN_SLACK_MS = 500;

export const CLAUDE_SPAWN_EVIDENCE_SOURCE = "runtime.claude-code.spawn";
export const CLAUDE_INIT_EVIDENCE_SOURCE = "runtime.claude-code.init";
export { CLAUDE_STOP_EVIDENCE_SOURCE } from "./stopEvidence.js";

export type ResolvedClaudeRuntime = {
  executablePath: string;
  /**
   * `dev:ino:size:mtimeNs` the file must have (the pin of the stored runtime). `null`: the runtime was never
   * pinned, so nothing is run until it is probed. Omitted: the caller already vouches for the file (tests).
   */
  identity?: string | null;
};

/** Structured facts the adapter observed, for callers (the capability verifier) that need more than the output stream. */
export type ClaudeSessionObserver = {
  onInit?(sessionId: string, info: InitObservation): void;
  onResult?(sessionId: string, info: ResultObservation): void;
  /** One call per hook event the CLI reported (the user's own hooks ran): a count signal only, the hook output is never read. */
  onHookEvent?(sessionId: string): void;
  /**
   * `alreadyGone`: the process tree had already exited when the stop ran, so no signal demonstrated a stop.
   * `confirmedDead` holds for `coverage` only; `survivors` = descendants found that are still alive (a count).
   */
  onStop?(
    sessionId: string,
    info: { alreadyGone: boolean; confirmedDead: boolean; coverage: StopCoverage; survivors: number },
  ): void;
};

export type ClaudeSessionRuntimeOptions = {
  /** Registered `claude-code` runtime behind a runtimeId, or undefined when there is none. */
  resolveRuntime(runtimeId: string): ResolvedClaudeRuntime | undefined;
  platform?: NodeJS.Platform;
  files?: ExecutableFs;
  /** The parent environment; only allow-listed names reach the child (no API keys, no tokens). */
  env?: NodeJS.ProcessEnv;
  isolation?: ClaudeIsolation;
  permissionMode?: ClaudePermissionMode;
  /** Used when the agent snapshot names no model. Only an alias or a Claude model id is accepted. */
  model?: string;
  maxBudgetUsd?: number;
  maxConcurrent?: number;
  initTimeoutMs?: number;
  stop?: StopOptions;
  shutdownStop?: StopOptions;
  /** Process-tree control used to stop sessions; tests inject one to simulate survivors. Default: the host's. */
  treeControl?: TreeControl;
  observer?: ClaudeSessionObserver;
  clock?: () => number;
};

type Source = "stdout" | "stderr" | "control";

type Tagged =
  | { src: "stdout" | "stderr"; result: IteratorResult<OutputLine> }
  | { src: "control"; result: IteratorResult<OutputDraft> };

type Entry = {
  sessionId: string;
  handle: RuntimeSessionHandle;
  proc: ProcessHandle;
  machine: ClaudeTurnMachine;
  parser: ClaudeStreamParser;
  stdout: AsyncIterator<OutputLine>;
  stderr: AsyncIterator<OutputLine>;
  control: AsyncQueue<OutputDraft>;
  preInit: NormalizedRuntimeEvent[];
  initSeen: boolean;
  exited: boolean;
  sequence: number;
  portStop: boolean;
  stopPromise: Promise<RuntimeStopResult> | undefined;
  /** Spawned but start() has not returned yet: a stop request ends the start instead of leaving a live process. */
  starting: boolean;
  cancelStart: () => void;
  startCancelled: Promise<"cancelled">;
};

const WORKSPACE_MESSAGES: Readonly<Record<WorkingDirectoryProblem, string>> = {
  not_absolute: "Thư mục làm việc không hợp lệ.",
  missing: "Thư mục làm việc không còn tồn tại.",
  not_directory: "Thư mục làm việc không còn là thư mục.",
  symlink: "Thư mục làm việc đã bị thay bằng liên kết tượng trưng.",
  path_changed: "Đường dẫn thư mục làm việc đã thay đổi kể từ lúc được kiểm tra.",
  outside_root: "Thư mục làm việc không còn nằm trong workspace được cấp.",
  replaced: "Thư mục làm việc đã bị thay thế sau khi được kiểm tra.",
};

const stopReasonOf = (reason: StopSessionInput["reason"]): StopReason => {
  switch (reason) {
    case "user_stop":
    case "run_stop":
      return "user";
    case "runtime_error":
      return "error";
    case "shutdown":
      return "shutdown";
  }
};

function readProcessCwd(pid: number): string | undefined {
  try {
    return fs.readlinkSync(`/proc/${String(pid)}/cwd`);
  } catch {
    return undefined;
  }
}

/**
 * SessionRuntimePort for Claude Code: one headless `claude -p` process per session, spoken to in
 * stream-json over pipes (spike 2026-12-05; ADR 0005). The backend picks the executable (the
 * registered runtime, re-checked right before every spawn), the arguments and the environment; the
 * browser contributes only the prompt text.
 *
 * Claude emits its `system/init` only after the first user message, so a session started with a
 * prompt waits for init (evidence: spawn + init) while a session started without one is `waiting`
 * on spawn evidence alone and shows its init with its first turn.
 */
export class ClaudeSessionRuntime implements SessionRuntimePort {
  private readonly entries = new Map<string, Entry>();
  private readonly finished = new Map<string, RuntimeStopResult>();
  private readonly settling = new Map<string, Promise<RuntimeStopResult>>();
  /**
   * Stops that began and have not finished, kept until `runStop` is done: an entry leaves `entries` as soon as its
   * output ends, but its tree may still be dying. Shutdown waits for these and the exit hook kills their groups.
   */
  private readonly stopping = new Map<string, { pid: number; entry: Entry; promise: Promise<unknown> }>();
  /** Starts in progress, from the concurrency check until they returned or aborted (spawned but not yet registered included). */
  private readonly starts = new Set<Promise<unknown>>();
  /** Starts that passed the concurrency check but have no process (entry) yet. */
  private reserved = 0;
  private closing = false;
  private readonly platform: NodeJS.Platform;
  private readonly files: ExecutableFs;
  private readonly env: NodeJS.ProcessEnv;
  private readonly maxConcurrent: number;
  private readonly initTimeoutMs: number;
  private readonly clock: () => number;

  constructor(private readonly options: ClaudeSessionRuntimeOptions) {
    this.platform = options.platform ?? process.platform;
    this.files = options.files ?? nodeExecutableFs;
    this.env = options.env ?? process.env;
    this.maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_CLAUDE_SESSIONS;
    this.initTimeoutMs = options.initTimeoutMs ?? CLAUDE_INIT_TIMEOUT_MS;
    this.clock = options.clock ?? Date.now;
  }

  /** Sessions with a live process (including those still starting). */
  get liveCount(): number {
    return this.entries.size + this.reserved;
  }

  async start(request: SessionStartRequest): Promise<SessionStartResult> {
    if (this.closing) {
      throw new SessionPortError(SESSION_ERROR_CODES.startFailed, "Backend đang tắt; không bắt đầu phiên mới.");
    }
    if (this.liveCount >= this.maxConcurrent) {
      throw new SessionPortError(
        SESSION_ERROR_CODES.startFailed,
        `Đã đạt giới hạn ${String(this.maxConcurrent)} phiên Claude Code chạy đồng thời; dừng một phiên rồi thử lại.`,
      );
    }
    this.reserved += 1;
    let reservationHeld = true;
    const releaseReservation = (): void => {
      if (!reservationHeld) return;
      reservationHeld = false;
      this.reserved -= 1;
    };
    const running = this.startReserved(request, releaseReservation).finally(releaseReservation);
    this.starts.add(running);
    try {
      return await running;
    } finally {
      this.starts.delete(running);
    }
  }

  private async startReserved(request: SessionStartRequest, releaseReservation: () => void): Promise<SessionStartResult> {
    const sessionId = request.session.sessionId;
    const resolved = this.options.resolveRuntime(request.session.runtimeId);
    if (resolved === undefined) {
      throw new SessionPortError(SESSION_ERROR_CODES.runtimeNotReady, "Runtime Claude Code không còn được đăng ký.");
    }
    const fsDeps = { platform: this.platform, files: this.files };
    const checked =
      resolved.identity === undefined
        ? validateExecutable("claude-code", resolved.executablePath, fsDeps)
        : validatePinnedExecutable("claude-code", resolved.executablePath, resolved.identity, fsDeps);
    if (!checked.ok) {
      throw new SessionPortError(
        SESSION_ERROR_CODES.runtimeNotReady,
        checked.reason.code === RUNTIME_ERROR_CODES.reprobeRequired
          ? "Tệp thực thi của Claude Code đã thay đổi hoặc chưa được ghim; hãy chạy kiểm tra (probe) lại runtime trước khi bắt đầu phiên."
          : `Không thể chạy Claude Code: ${checked.reason.message}`,
      );
    }

    const directory = verifyWorkingDirectory(request.cwd, {
      platform: this.platform,
      ...(request.workspaceRoot === undefined ? {} : { workspaceRoot: request.workspaceRoot }),
    });
    if (!directory.ok) {
      throw new SessionPortError(SESSION_ERROR_CODES.workspaceBlocked, WORKSPACE_MESSAGES[directory.problem]);
    }

    const model = request.agent?.model ?? this.options.model;
    let args: string[];
    try {
      args = buildClaudeHeadlessArgs({
        session: { mode: "new", sessionId },
        includePartialMessages: false,
        ...(this.options.isolation === undefined ? {} : { isolation: this.options.isolation }),
        ...(this.options.permissionMode === undefined ? {} : { permissionMode: this.options.permissionMode }),
        ...(model === undefined ? {} : { model }),
        ...(this.options.maxBudgetUsd === undefined ? {} : { maxBudgetUsd: this.options.maxBudgetUsd }),
      });
    } catch (error) {
      if (error instanceof ClaudeArgsError) {
        throw new SessionPortError(SESSION_ERROR_CODES.startFailed, "Cấu hình phiên không hợp lệ cho Claude Code.");
      }
      throw error;
    }

    let proc: ProcessHandle;
    try {
      proc = await spawnProcess({
        file: checked.realPath,
        expectedIdentity: checked.identity,
        args,
        cwd: directory.canonicalPath,
        env: buildRuntimeEnv(this.env, { caseInsensitive: this.platform === "win32" }),
        maxLineBytes: CLAUDE_MAX_LINE_BYTES,
        ...(this.options.treeControl === undefined ? {} : { treeControl: this.options.treeControl }),
        ...(this.options.stop === undefined ? {} : { stop: this.options.stop }),
      });
    } catch (error) {
      if (error instanceof ProcessSpawnError) {
        throw new SessionPortError(SESSION_ERROR_CODES.startFailed, "Không khởi động được tiến trình Claude Code.");
      }
      throw error;
    }

    const spawnedAt = new Date(this.clock()).toISOString();
    let cancelStart: () => void = () => undefined;
    const startCancelled = new Promise<"cancelled">((resolve) => {
      cancelStart = () => {
        resolve("cancelled");
      };
    });
    const entry: Entry = {
      sessionId,
      handle: {
        sessionId,
        runtimeId: request.session.runtimeId,
        nativeHandleId: `claude-${randomUUID()}`,
        createdAt: spawnedAt,
        evidence: [{ source: CLAUDE_SPAWN_EVIDENCE_SOURCE, occurredAt: spawnedAt, status: "verified" }],
      },
      proc,
      machine: new ClaudeTurnMachine(request.initialPrompt === undefined ? "waiting" : "running"),
      parser: createClaudeStreamParser(),
      stdout: proc.stdout[Symbol.asyncIterator](),
      stderr: proc.stderr[Symbol.asyncIterator](),
      control: new AsyncQueue<OutputDraft>(),
      preInit: [],
      initSeen: false,
      exited: false,
      sequence: 0,
      portStop: false,
      stopPromise: undefined,
      starting: true,
      cancelStart,
      startCancelled,
    };
    void proc.exit.then(() => {
      entry.exited = true;
    });

    // Visible to shutdown() from the moment the process exists, not only once the start has finished.
    this.entries.set(entry.handle.nativeHandleId, entry);
    releaseReservation();
    try {
      if (this.closing) throw this.shuttingDown();
      this.confirmWorkingDirectory(proc.pid, directory.canonicalPath);
      if (request.initialPrompt !== undefined) {
        await proc.write(encodeUserMessage(request.initialPrompt));
        await this.waitForInit(entry);
      }
      if (this.closing) throw this.shuttingDown();
    } catch (error) {
      this.entries.delete(entry.handle.nativeHandleId);
      await this.abortStart(entry);
      throw error;
    }
    entry.starting = false;
    return {
      handle: entry.handle,
      output: this.stream(entry),
      process: { pid: proc.pid, startedAt: proc.startedAt },
    };
  }

  private shuttingDown(): SessionPortError {
    return new SessionPortError(SESSION_ERROR_CODES.startFailed, "Backend đang tắt; phiên đang khởi động bị hủy.");
  }

  /** Linux: the child's real cwd must be the directory that was verified (a swap between check and spawn is caught here). */
  private confirmWorkingDirectory(pid: number, expected: string): void {
    if (this.platform !== "linux") return;
    const actual = readProcessCwd(pid);
    if (actual !== undefined && actual !== expected) {
      throw new SessionPortError(SESSION_ERROR_CODES.workspaceBlocked, WORKSPACE_MESSAGES.replaced);
    }
  }

  private async waitForInit(entry: Entry): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        resolve("timeout");
      }, this.initTimeoutMs);
    });
    try {
      for (;;) {
        const winner = await Promise.race([entry.stdout.next(), timedOut, entry.startCancelled]);
        if (winner === "cancelled") throw this.shuttingDown();
        if (winner === "timeout") {
          throw new SessionPortError(
            SESSION_ERROR_CODES.startFailed,
            `Claude Code không báo sẵn sàng trong ${String(Math.round(this.initTimeoutMs / 1000))} giây.`,
          );
        }
        if (winner.done === true) {
          throw new SessionPortError(
            SESSION_ERROR_CODES.startFailed,
            "Tiến trình Claude Code đã thoát trước khi báo sẵn sàng.",
          );
        }
        const line = winner.value;
        for (const event of entry.parser.parseLine(line.text, { truncated: line.truncated })) {
          if (event.kind === "session_init") {
            this.markInit(entry, initObservationOf(event));
            return;
          }
          if (event.kind === "hook_event") {
            this.notify(() => this.options.observer?.onHookEvent?.(entry.sessionId));
            continue;
          }
          if (entry.preInit.length < MAX_BUFFERED_PRE_INIT_EVENTS) entry.preInit.push(event);
        }
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private markInit(entry: Entry, info: InitObservation): void {
    if (entry.initSeen) return;
    entry.initSeen = true;
    entry.handle = {
      ...entry.handle,
      evidence: [
        ...entry.handle.evidence,
        { source: CLAUDE_INIT_EVIDENCE_SOURCE, occurredAt: new Date(this.clock()).toISOString(), status: "verified" },
      ],
    };
    this.notify(() => this.options.observer?.onInit?.(entry.sessionId, info));
  }

  private notify(callback: () => void): void {
    try {
      callback();
    } catch {
      // An observer must never break the session.
    }
  }

  private async abortStart(entry: Entry): Promise<void> {
    await this.track(
      entry,
      entry.proc.stop("error", this.options.stop).then(
        () => undefined,
        () => undefined,
      ),
    );
    void entry.stdout.return?.();
    void entry.stderr.return?.();
    entry.proc.stdout.destroy();
    entry.proc.stderr.destroy();
  }

  private emit(entry: Entry, draft: OutputDraft): RuntimeOutputEvent {
    entry.sequence += 1;
    return {
      sessionId: entry.sessionId,
      eventId: `e${String(entry.sequence)}`,
      occurredAt: new Date(this.clock()).toISOString(),
      outputType: draft.outputType,
      sequence: entry.sequence,
      payload: {
        ...(draft.text === undefined ? {} : { text: draft.text }),
        ...(draft.state === undefined ? {} : { state: draft.state }),
        ...(draft.errorCode === undefined ? {} : { errorCode: draft.errorCode }),
      },
    };
  }

  private applyEvent(entry: Entry, event: NormalizedRuntimeEvent): RuntimeOutputEvent[] {
    if (event.kind === "hook_event") this.notify(() => this.options.observer?.onHookEvent?.(entry.sessionId));
    const step = entry.machine.consume(event);
    if (step.init !== undefined) this.markInit(entry, step.init);
    const { result } = step;
    if (result !== undefined) this.notify(() => this.options.observer?.onResult?.(entry.sessionId, result));
    if (step.failure !== undefined) {
      void entry.proc.stop("error", this.options.stop).catch(() => undefined);
    }
    return step.drafts.map((draft) => this.emit(entry, draft));
  }

  private async *stream(entry: Entry): AsyncGenerator<RuntimeOutputEvent, void, undefined> {
    try {
      for (const draft of entry.machine.openingDrafts()) yield this.emit(entry, draft);
      for (const event of entry.preInit.splice(0)) yield* this.applyEvent(entry, event);

      const pending = new Map<Source, Promise<Tagged>>();
      const arm = (src: Source): void => {
        switch (src) {
          case "stdout":
          case "stderr":
            pending.set(
              src,
              entry[src].next().then((result): Tagged => ({ src, result })),
            );
            return;
          case "control":
            pending.set(
              src,
              entry.control.next().then((result): Tagged => ({ src, result })),
            );
        }
      };
      arm("stdout");
      arm("stderr");
      arm("control");
      let stdoutDone = false;
      let stderrDone = false;
      let sliceStartedAt = performance.now();

      while (pending.size > 0) {
        const tagged = await Promise.race(pending.values());
        if (performance.now() - sliceStartedAt > MAX_SLICE_MS) {
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
          sliceStartedAt = performance.now();
        }
        pending.delete(tagged.src);
        if (tagged.result.done === true) {
          if (tagged.src === "stdout") stdoutDone = true;
          if (tagged.src === "stderr") stderrDone = true;
          if (stdoutDone && stderrDone) entry.control.close();
          continue;
        }
        if (tagged.src === "control") {
          yield this.emit(entry, tagged.result.value);
        } else if (tagged.src === "stderr") {
          const text = tagged.result.value.text;
          if (text.length > 0) yield this.emit(entry, { outputType: "stderr", text });
        } else {
          const line = tagged.result.value;
          for (const event of entry.parser.parseLine(line.text, { truncated: line.truncated })) {
            yield* this.applyEvent(entry, event);
          }
        }
        arm(tagged.src);
      }

      yield* await this.finalEvents(entry);
    } finally {
      this.release(entry);
    }
  }

  private async finalEvents(entry: Entry): Promise<RuntimeOutputEvent[]> {
    const exit = await Promise.race([
      entry.proc.exit,
      new Promise<undefined>((resolve) => {
        setTimeout(() => {
          resolve(undefined);
        }, EXIT_WAIT_AFTER_CLOSED_STREAMS_MS).unref();
      }),
    ]);
    const stopping = entry.stopPromise;
    if (entry.portStop && stopping !== undefined) {
      const result = await stopping;
      return result.lifecycle === "stopped" ? [this.emit(entry, { outputType: "state", state: "stopped" })] : [];
    }
    const crashed = exit === undefined || exit.code !== 0 || exit.signal !== null;
    const step = entry.machine.fail(crashed ? "process_crashed" : "process_exited");
    return step.drafts.map((draft) => this.emit(entry, draft));
  }

  /** The output ended (or its reader left): free the slot and make sure no process of the tree survives. */
  private release(entry: Entry): void {
    this.entries.delete(entry.handle.nativeHandleId);
    entry.control.close();
    void entry.stdout.return?.();
    void entry.stderr.return?.();
    const id = entry.handle.nativeHandleId;
    const stopping = entry.stopPromise ?? this.runStop(entry, "error", this.options.stop);
    entry.stopPromise = stopping;
    this.settling.set(id, stopping);
    void stopping.then((result) => {
      this.remember(id, result);
      this.settling.delete(id);
    });
  }

  private remember(nativeHandleId: string, result: RuntimeStopResult): void {
    this.finished.set(nativeHandleId, result);
    for (const oldest of this.finished.keys()) {
      if (this.finished.size <= MAX_REMEMBERED_STOPS) break;
      this.finished.delete(oldest);
    }
  }

  async send(handle: RuntimeSessionHandle, text: string): Promise<void> {
    const entry = this.entries.get(handle.nativeHandleId);
    if (entry === undefined || entry.exited) {
      throw new SessionPortError(SESSION_ERROR_CODES.resumeUnavailable, "Tiến trình Claude Code của phiên đã thoát.");
    }
    let encoded: string;
    try {
      encoded = encodeUserMessage(text);
    } catch (error) {
      if (error instanceof ClaudeArgsError) {
        throw new SessionPortError(SESSION_ERROR_CODES.resumeUnavailable, "Tin nhắn không hợp lệ.");
      }
      throw error;
    }
    const running = entry.machine.beginTurn();
    if (running === undefined) {
      throw new SessionPortError(
        SESSION_ERROR_CODES.invalidTransition,
        "Phiên đang xử lý một lượt; chỉ gửi được tin nhắn khi phiên đang chờ.",
      );
    }
    entry.control.push(running);
    try {
      await entry.proc.write(encoded);
    } catch {
      throw new SessionPortError(SESSION_ERROR_CODES.resumeUnavailable, "Không gửi được tin nhắn tới Claude Code.");
    }
  }

  async stop(input: StopSessionInput): Promise<RuntimeStopResult> {
    const id = input.handle.nativeHandleId;
    const entry = this.entries.get(id);
    if (entry === undefined) {
      const settled = this.settling.get(id);
      if (settled !== undefined) return settled;
      return this.finished.get(id) ?? { handle: input.handle, lifecycle: "unknown", evidence: [] };
    }
    return this.stopEntry(entry, stopReasonOf(input.reason));
  }

  private async stopEntry(entry: Entry, reason: StopReason): Promise<RuntimeStopResult> {
    if (entry.stopPromise !== undefined) return entry.stopPromise;
    if (entry.starting) entry.cancelStart();
    entry.portStop = true;
    const options = reason === "shutdown" ? (this.options.shutdownStop ?? DEFAULT_SHUTDOWN_STOP) : this.options.stop;
    const stopping = this.runStop(entry, reason, options);
    entry.stopPromise = stopping;
    const result = await stopping;
    if (result.lifecycle === "stopped") {
      this.entries.delete(entry.handle.nativeHandleId);
      this.remember(entry.handle.nativeHandleId, result);
    } else {
      entry.stopPromise = undefined;
      entry.portStop = false;
    }
    return result;
  }

  /** Registers `stopping` as the stop in progress of this entry's process until it settles. Never rejects if `stopping` does not. */
  private track<T>(entry: Entry, stopping: Promise<T>): Promise<T> {
    const id = entry.handle.nativeHandleId;
    const record = { pid: entry.proc.pid, entry, promise: stopping };
    this.stopping.set(id, record);
    void stopping.then(
      () => this.forgetStop(id, record),
      () => this.forgetStop(id, record),
    );
    return stopping;
  }

  private forgetStop(id: string, record: { promise: Promise<unknown> }): void {
    if (this.stopping.get(id) === record) this.stopping.delete(id);
  }

  private runStop(entry: Entry, reason: StopReason, options: StopOptions | undefined): Promise<RuntimeStopResult> {
    return this.track(entry, this.executeStop(entry, reason, options));
  }

  private async executeStop(entry: Entry, reason: StopReason, options: StopOptions | undefined): Promise<RuntimeStopResult> {
    let evidence: StopEvidence;
    try {
      evidence = await entry.proc.stop(reason, options);
    } catch {
      return { handle: entry.handle, lifecycle: "failed", evidence: [] };
    }
    this.notify(() =>
      this.options.observer?.onStop?.(entry.sessionId, {
        alreadyGone: evidence.alreadyGone,
        confirmedDead: evidence.confirmedDead,
        coverage: evidence.verification.coverage,
        survivors: evidence.verification.descendants?.survivors ?? 0,
      }),
    );
    const ref = stopEvidenceRef(evidence);
    return { handle: entry.handle, lifecycle: stopLifecycleOf(evidence, ref), stoppedAt: evidence.completedAt, evidence: [ref] };
  }

  /**
   * Stops every process this port still runs, those still starting and those whose stop already began included,
   * and returns when none is left or the patience (the shutdown grace) is used up and the rest was force-stopped.
   * Later starts are refused. Never throws.
   */
  async shutdown(): Promise<void> {
    this.closing = true;
    const shutdownStop = this.options.shutdownStop ?? DEFAULT_SHUTDOWN_STOP;
    const patienceMs = (shutdownStop.graceMs ?? DEFAULT_SHUTDOWN_STOP.graceMs ?? 0) + SHUTDOWN_SLACK_MS;
    await Promise.allSettled([...this.entries.values()].map((entry) => this.stopEntry(entry, "shutdown")));
    const settled = async (): Promise<void> => {
      while (this.starts.size > 0 || this.stopping.size > 0) {
        await Promise.allSettled([...this.starts, ...[...this.stopping.values()].map((record) => record.promise)]);
      }
    };
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<"late">((resolve) => {
      timer = setTimeout(() => {
        resolve("late");
      }, patienceMs);
    });
    const outcome = await Promise.race([settled().then(() => "settled" as const), patience]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === "late") await this.forceStopRemaining(shutdownStop);
  }

  /** The stops still running after the patience: one more, without grace, for each process that has not settled. */
  private async forceStopRemaining(options: StopOptions): Promise<void> {
    const remaining = new Map<number, Entry>();
    for (const entry of this.entries.values()) remaining.set(entry.proc.pid, entry);
    for (const record of this.stopping.values()) remaining.set(record.pid, record.entry);
    await Promise.allSettled([...remaining.values()].map((entry) => entry.proc.forceStop(options)));
  }

  /** SIGKILL of every process group still known (running or being stopped); synchronous last resort for `process.on("exit")`. Never throws. */
  killAllSync(): void {
    const pids = new Set<number>([...this.entries.values()].map((entry) => entry.proc.pid));
    for (const record of this.stopping.values()) pids.add(record.pid);
    for (const pid of pids) {
      try {
        process.kill(this.platform === "win32" ? pid : -pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
}
