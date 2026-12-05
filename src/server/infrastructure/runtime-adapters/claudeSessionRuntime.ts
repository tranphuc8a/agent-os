import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  SESSION_ERROR_CODES,
  type EvidenceRef,
  type RuntimeOutputEvent,
  type RuntimeSessionHandle,
  type RuntimeStopResult,
  type StopSessionInput,
} from "../../../shared/contracts/index.js";
import { validateExecutable } from "../../application/runtime/pathCheck.js";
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
  type StopEvidence,
  type StopOptions,
  type StopReason,
} from "../process/index.js";
import { AsyncQueue } from "./asyncQueue.js";
import {
  ClaudeTurnMachine,
  initObservationOf,
  type InitObservation,
  type OutputDraft,
  type ResultObservation,
} from "./claudeTurnMachine.js";

export const MAX_CONCURRENT_CLAUDE_SESSIONS = 4;
export const CLAUDE_INIT_TIMEOUT_MS = 30_000;

const MAX_BUFFERED_PRE_INIT_EVENTS = 50;
const MAX_REMEMBERED_STOPS = 200;
const EXIT_WAIT_AFTER_CLOSED_STREAMS_MS = 5000;
const DEFAULT_SHUTDOWN_STOP: StopOptions = { graceMs: 1500, verifyTimeoutMs: 3000 };

export const CLAUDE_SPAWN_EVIDENCE_SOURCE = "runtime.claude-code.spawn";
export const CLAUDE_INIT_EVIDENCE_SOURCE = "runtime.claude-code.init";
export const CLAUDE_STOP_EVIDENCE_SOURCE = "runtime.claude-code.stop";

export type ResolvedClaudeRuntime = { executablePath: string };

/** Structured facts the adapter observed, for callers (the capability verifier) that need more than the output stream. */
export type ClaudeSessionObserver = {
  onInit?(sessionId: string, info: InitObservation): void;
  onResult?(sessionId: string, info: ResultObservation): void;
  /** One call per hook event the CLI reported (the user's own hooks ran): a count signal only, the hook output is never read. */
  onHookEvent?(sessionId: string): void;
  /** `alreadyGone`: the process tree had already exited when the stop ran, so no signal demonstrated a stop. */
  onStop?(sessionId: string, info: { alreadyGone: boolean; confirmedDead: boolean }): void;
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
  private starting = 0;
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
    return this.entries.size + this.starting;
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
    this.starting += 1;
    try {
      return await this.startReserved(request);
    } finally {
      this.starting -= 1;
    }
  }

  private async startReserved(request: SessionStartRequest): Promise<SessionStartResult> {
    const sessionId = request.session.sessionId;
    const resolved = this.options.resolveRuntime(request.session.runtimeId);
    if (resolved === undefined) {
      throw new SessionPortError(SESSION_ERROR_CODES.runtimeNotReady, "Runtime Claude Code không còn được đăng ký.");
    }
    const checked = validateExecutable("claude-code", resolved.executablePath, {
      platform: this.platform,
      files: this.files,
    });
    if (!checked.ok) {
      throw new SessionPortError(
        SESSION_ERROR_CODES.runtimeNotReady,
        `Không thể chạy Claude Code: ${checked.reason.message}`,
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
        file: checked.normalizedPath,
        args,
        cwd: directory.canonicalPath,
        env: buildRuntimeEnv(this.env, { caseInsensitive: this.platform === "win32" }),
        ...(this.options.stop === undefined ? {} : { stop: this.options.stop }),
      });
    } catch (error) {
      if (error instanceof ProcessSpawnError) {
        throw new SessionPortError(SESSION_ERROR_CODES.startFailed, "Không khởi động được tiến trình Claude Code.");
      }
      throw error;
    }

    const spawnedAt = new Date(this.clock()).toISOString();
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
    };
    void proc.exit.then(() => {
      entry.exited = true;
    });

    try {
      this.confirmWorkingDirectory(proc.pid, directory.canonicalPath);
      if (request.initialPrompt !== undefined) {
        await proc.write(encodeUserMessage(request.initialPrompt));
        await this.waitForInit(entry);
      }
    } catch (error) {
      await this.abortStart(entry);
      throw error;
    }

    this.entries.set(entry.handle.nativeHandleId, entry);
    return {
      handle: entry.handle,
      output: this.stream(entry),
      process: { pid: proc.pid, startedAt: proc.startedAt },
    };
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
        const winner = await Promise.race([entry.stdout.next(), timedOut]);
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
    try {
      await entry.proc.stop("error", this.options.stop);
    } catch {
      // The tree is probed again below through the exit promise; nothing more can be done here.
    }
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

      while (pending.size > 0) {
        const tagged = await Promise.race(pending.values());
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

  private async runStop(entry: Entry, reason: StopReason, options: StopOptions | undefined): Promise<RuntimeStopResult> {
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
      }),
    );
    const refs: EvidenceRef[] = [
      {
        source: CLAUDE_STOP_EVIDENCE_SOURCE,
        occurredAt: evidence.completedAt,
        status: evidence.confirmedDead ? "verified" : "unknown",
      },
    ];
    const lifecycle = evidence.confirmedDead
      ? "stopped"
      : evidence.signals.some((signal) => signal.outcome === "failed")
        ? "failed"
        : "unknown";
    return { handle: entry.handle, lifecycle, stoppedAt: evidence.completedAt, evidence: refs };
  }

  /** Stops every process this port still runs; later starts are refused. Never throws. */
  async shutdown(): Promise<void> {
    this.closing = true;
    await Promise.allSettled([...this.entries.values()].map((entry) => this.stopEntry(entry, "shutdown")));
  }
}
