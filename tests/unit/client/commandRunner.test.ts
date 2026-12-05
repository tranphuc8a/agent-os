import { describe, expect, it } from "vitest";
import type { ClientResult } from "../../../src/client/api/client.js";
import { MESSAGES } from "../../../src/client/api/client.js";
import { createCommandRunner, type CommandSpec } from "../../../src/client/features/runtime/commandRunner.js";
import type { CommandIds, CommandOutcome } from "../../../src/client/features/runtime/runtimeApi.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import { UNKNOWN_OUTCOME_TEXT } from "../../../src/client/features/runtime/runtimeView.js";

function counterIds(): () => CommandIds {
  let n = 0;
  return () => {
    n += 1;
    return { commandId: `command-${String(n)}`, correlationId: `correlation-${String(n)}` };
  };
}

const failure = (kind: "network" | "session_required" | "api_error", code?: string): ClientResult<string> => ({
  ok: false,
  error: { kind, message: kind === "network" ? MESSAGES.network : "Thông điệp cố định", retryable: kind === "network", ...(code === undefined ? {} : { code }) },
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function spec(
  call: (ids: CommandIds) => Promise<CommandOutcome<string>>,
  overrides: Partial<CommandSpec<string>> = {},
): CommandSpec<string> {
  return { key: "probe:1", progress: "Đang kiểm tra…", call, success: (data) => `Xong ${data}`, failure: "Không thể kiểm tra", ...overrides };
}

describe("command runner", () => {
  it("marks the command busy with a progress text, then announces success only for ok results", async () => {
    const runner = createCommandRunner(counterIds());
    const gate = deferred<CommandOutcome<string>>();
    const pending = runner.run(spec(() => gate.promise));
    expect(runner.getSnapshot().busy.has("probe:1")).toBe(true);
    expect(runner.getSnapshot().announcement).toEqual({ tone: "progress", text: "Đang kiểm tra…", key: "probe:1" });
    gate.resolve({ commandId: "c", correlationId: "r", result: { ok: true, data: "A", evidence: [] } });
    await pending;
    expect(runner.getSnapshot().busy.size).toBe(0);
    expect(runner.getSnapshot().announcement).toEqual({ tone: "ok", text: "Xong A", key: "probe:1" });
  });

  it("ignores a second identical run while the first is in flight (double click)", async () => {
    const runner = createCommandRunner(counterIds());
    const gate = deferred<CommandOutcome<string>>();
    let calls = 0;
    const call = () => {
      calls += 1;
      return gate.promise;
    };
    const first = runner.run(spec(call));
    const second = await runner.run(spec(call));
    expect(second).toBeUndefined();
    expect(calls).toBe(1);
    gate.resolve({ commandId: "c", correlationId: "r", result: { ok: true, data: "A", evidence: [] } });
    await first;
    expect(calls).toBe(1);
  });

  it("allows different keys at once and notifies subscribers until they unsubscribe", async () => {
    const runner = createCommandRunner(counterIds());
    let notified = 0;
    const unsubscribe = runner.subscribe(() => {
      notified += 1;
    });
    const gate = deferred<CommandOutcome<string>>();
    const a = runner.run(spec(() => gate.promise, { key: "probe:a" }));
    const b = runner.run(spec(() => gate.promise, { key: "probe:b" }));
    expect([...runner.getSnapshot().busy].sort()).toEqual(["probe:a", "probe:b"]);
    gate.resolve({ commandId: "c", correlationId: "r", result: { ok: true, data: "A", evidence: [] } });
    await Promise.all([a, b]);
    unsubscribe();
    const before = notified;
    await runner.run(spec(() => Promise.resolve({ commandId: "c", correlationId: "r", result: { ok: true, data: "A", evidence: [] } })));
    expect(before).toBeGreaterThan(0);
    expect(notified).toBe(before);
  });

  it("keeps the same ids after an unknown outcome and says the result is unknown", async () => {
    const runner = createCommandRunner(counterIds());
    const seen: string[] = [];
    const network = (ids: CommandIds) => {
      seen.push(ids.commandId);
      return Promise.resolve({ ...ids, result: failure("network") });
    };
    await runner.run(spec(network));
    expect(runner.getSnapshot().announcement?.tone).toBe("error");
    expect(runner.getSnapshot().announcement?.text).toContain(UNKNOWN_OUTCOME_TEXT);
    await runner.run(spec(network));
    expect(seen).toEqual(["command-1", "command-1"]);
    await runner.run(spec((ids) => {
      seen.push(ids.commandId);
      return Promise.resolve({ ...ids, result: { ok: true, data: "A", evidence: [] } });
    }));
    expect(seen).toEqual(["command-1", "command-1", "command-1"]);
    await runner.run(spec((ids) => {
      seen.push(ids.commandId);
      return Promise.resolve({ ...ids, result: { ok: true, data: "A", evidence: [] } });
    }));
    expect(seen[3]).toBe("command-2");
  });

  it("uses fresh ids after a definitive refusal and announces it as an error, never as success", async () => {
    const runner = createCommandRunner(counterIds());
    const seen: string[] = [];
    const refuse = (ids: CommandIds) => {
      seen.push(ids.commandId);
      return Promise.resolve({ ...ids, result: failure("api_error", "RUNTIME_NOT_FOUND") });
    };
    const result = await runner.run(spec(refuse));
    expect(result?.ok).toBe(false);
    expect(runner.getSnapshot().announcement).toEqual({ tone: "error", text: "Không thể kiểm tra: Thông điệp cố định", key: "probe:1" });
    await runner.run(spec(refuse));
    expect(seen).toEqual(["command-1", "command-2"]);
  });

  it("announces the launch instructions for a missing session", async () => {
    const runner = createCommandRunner(counterIds());
    await runner.run(spec((ids) => Promise.resolve({ ...ids, result: failure("session_required") })));
    expect(runner.getSnapshot().announcement?.text).toContain(MISSING_SESSION_TEXT);
  });

  it("lets the caller replace the failure text for errors shown elsewhere", async () => {
    const runner = createCommandRunner(counterIds());
    await runner.run(
      spec((ids) => Promise.resolve({ ...ids, result: failure("api_error", "RUNTIME_PATH_NOT_ALLOWED") }), {
        describeFailure: (error) => (error.code === "RUNTIME_PATH_NOT_ALLOWED" ? "Xem ô nhập" : undefined),
      }),
    );
    expect(runner.getSnapshot().announcement).toEqual({ tone: "error", text: "Xem ô nhập", key: "probe:1" });
  });

  it("treats a thrown call as an unknown outcome and releases the busy flag", async () => {
    const runner = createCommandRunner(counterIds());
    const result = await runner.run(spec(() => Promise.reject(new Error("boom"))));
    expect(result).toBeUndefined();
    expect(runner.getSnapshot().busy.size).toBe(0);
    expect(runner.getSnapshot().announcement?.tone).toBe("error");
  });
});
