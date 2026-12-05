import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RuntimeOutputEvent } from "../../src/shared/contracts/index.js";
import type { SessionStartRequest } from "../../src/server/application/sessions/runtimePort.js";
import type { SessionStartResult } from "../../src/server/application/sessions/runtimePort.js";
import { FAKE_CLI, isAlive } from "./processKit.js";

export type FakeClaudeOptions = {
  scenario?: string;
  reply?: string;
  initDelayMs?: number;
  cost?: number;
  /** With scenario `escaped-child`: the fake writes the pid of its setsid grandchild here (`FakeClaude.childPid()`). */
  recordChild?: boolean;
};

export type FakeClaudeRecord = {
  args: string[];
  envNames: string[];
  cwd: string;
  pid: number;
  ppid: number;
};

export type FakeClaude = {
  /** Path registered as the runtime's executable: a script named `claude` that runs the fake CLI. */
  file: string;
  recordPath: string;
  record(): FakeClaudeRecord;
  /** pid of the fake process once it started and wrote its record. */
  pid(): number;
  /** pid of the escaped (setsid) grandchild; only with `recordChild`. */
  childPid(): number;
  childRecordPath: string;
};

let counter = 0;

/** A POSIX `claude` wrapper that starts the fake runtime CLI in `claude-session` mode with the given scenario. */
export function makeFakeClaude(root: string, options: FakeClaudeOptions = {}): FakeClaude {
  counter += 1;
  const dir = path.join(root, `fake-claude-${String(counter)}`);
  fs.mkdirSync(dir, { recursive: true });
  const recordPath = path.join(dir, "record.json");
  const file = path.join(dir, "claude");
  const childRecordPath = path.join(dir, "child.pid");
  const flags = [
    "--mode=claude-session",
    `--scenario=${options.scenario ?? "ok"}`,
    `--record=${recordPath}`,
    ...(options.reply === undefined ? [] : [`--reply=${options.reply}`]),
    ...(options.initDelayMs === undefined ? [] : [`--init-delay=${String(options.initDelayMs)}`]),
    ...(options.cost === undefined ? [] : [`--cost=${String(options.cost)}`]),
    ...(options.recordChild === true ? [`--child-record=${childRecordPath}`] : []),
  ];
  const quoted = [process.execPath, FAKE_CLI, ...flags].map((part) => `'${part}'`).join(" ");
  fs.writeFileSync(file, `#!/bin/sh\nexec ${quoted} "$@"\n`);
  fs.chmodSync(file, 0o755);
  const record = (): FakeClaudeRecord => JSON.parse(fs.readFileSync(recordPath, "utf8")) as FakeClaudeRecord;
  return {
    file,
    recordPath,
    record,
    pid: () => record().pid,
    childPid: () => Number(fs.readFileSync(childRecordPath, "utf8")),
    childRecordPath,
  };
}

export function startRequest(
  cwd: string,
  extra: Partial<SessionStartRequest> & { runtimeId?: string } = {},
): SessionStartRequest {
  const { runtimeId, ...rest } = extra;
  return {
    session: {
      sessionId: randomUUID(),
      runtimeId: runtimeId ?? "runtime-1",
      correlationId: randomUUID(),
    },
    cwd,
    ...rest,
  };
}

/** Reads events until `predicate` matches (inclusive) or the stream ends; returns everything read. */
export async function readUntil(
  started: Pick<SessionStartResult, "output">,
  predicate: (event: RuntimeOutputEvent) => boolean,
): Promise<RuntimeOutputEvent[]> {
  const seen: RuntimeOutputEvent[] = [];
  const iterator = started.output[Symbol.asyncIterator]();
  for (;;) {
    const next = await iterator.next();
    if (next.done === true) return seen;
    seen.push(next.value);
    if (predicate(next.value)) return seen;
  }
}

export async function readAll(started: Pick<SessionStartResult, "output">): Promise<RuntimeOutputEvent[]> {
  const seen: RuntimeOutputEvent[] = [];
  for await (const event of started.output) seen.push(event);
  return seen;
}

export const isState = (state: string) => (event: RuntimeOutputEvent) =>
  event.outputType === "state" && event.payload.state === state;

export async function eventually(check: () => boolean, description: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const isGone = (pid: number): boolean => !isAlive(pid);
