import { describe, expect, it } from "vitest";
import { RUNTIME_ERROR_CODES, type RuntimeVerification } from "../../../src/shared/contracts/index.js";
import { createApiClient, type ClientResult } from "../../../src/client/api/client.js";
import { createCommandRunner } from "../../../src/client/features/runtime/commandRunner.js";
import {
  createRuntimeApi,
  VERIFY_TIMEOUT_MS,
  type CommandIds,
  type CommandOutcome,
  type RuntimeApi,
} from "../../../src/client/features/runtime/runtimeApi.js";
import { RUNTIME_ERROR_MESSAGES, UNKNOWN_OUTCOME_TEXT } from "../../../src/client/features/runtime/runtimeView.js";
import {
  canConfirmVerify,
  describeVerifySuccess,
  formatUsd,
  NO_VERIFIER_TEXT,
  startVerification,
  verifyAvailability,
  verifyKey,
} from "../../../src/client/features/runtime/verifyFlow.js";
import { makeRuntime, RUNTIME_ID } from "./runtimeTestKit.js";

const VERIFICATION: RuntimeVerification = {
  runtimeId: RUNTIME_ID,
  lifecycle: "ready",
  checkedAt: "2026-12-05T08:10:00.000Z",
  capabilities: { start: "supported", output: "supported", stop: "supported" },
  observed: ["start", "output", "stop"],
  costUsd: 0.0123,
};

function counterIds(): () => CommandIds {
  let n = 0;
  return () => {
    n += 1;
    return { commandId: `command-${String(n)}`, correlationId: `correlation-${String(n)}` };
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Verify = RuntimeApi["verifyCapabilities"];

function fakeApi(verify: Verify): RuntimeApi {
  const unused = () => Promise.reject(new Error("not used"));
  return { loadRuntimes: unused, discover: unused, register: unused, probe: unused, verifyCapabilities: verify };
}

const ok = (ids: CommandIds): CommandOutcome<RuntimeVerification> => ({
  ...ids,
  result: { ok: true, data: VERIFICATION, evidence: [] },
});
const refused = (ids: CommandIds, code: string, kind: "api_error" | "network" = "api_error"): CommandOutcome<RuntimeVerification> => ({
  ...ids,
  result: {
    ok: false,
    error: { kind, code, message: RUNTIME_ERROR_MESSAGES[code] ?? "Backend từ chối yêu cầu.", retryable: kind === "network" },
  },
});

describe("verify availability", () => {
  it("offers verification only for an existing, logged-in-capable Claude Code runtime", () => {
    for (const lifecycle of ["ready", "unready", "unknown", "registered", "discovered", "error"] as const) {
      expect(verifyAvailability(makeRuntime({ lifecycle })).kind).toBe("available");
    }
    for (const lifecycle of ["not_installed", "unregistered", "disabled", "authentication_required"] as const) {
      expect(verifyAvailability(makeRuntime({ lifecycle })).kind).toBe("blocked");
    }
    expect(verifyAvailability(makeRuntime({ executablePath: undefined })).kind).toBe("blocked");
  });

  it("never offers it for Gemini or Antigravity, with the ADR 0009 explanation", () => {
    for (const kind of ["gemini-cli", "antigravity-cli"] as const) {
      expect(verifyAvailability(makeRuntime({ kind, lifecycle: "ready" }))).toEqual({ kind: "no_verifier", text: NO_VERIFIER_TEXT });
    }
  });
});

describe("cost confirmation gate", () => {
  it("lets the confirm button act only after the acknowledgement and while idle", () => {
    expect(canConfirmVerify(false, false)).toBe(false);
    expect(canConfirmVerify(true, true)).toBe(false);
    expect(canConfirmVerify(true, false)).toBe(true);
  });

  it("sends nothing without the acknowledgement", async () => {
    let calls = 0;
    const runner = createCommandRunner(counterIds());
    const api = fakeApi((_, ids) => {
      calls += 1;
      return Promise.resolve(ok(ids ?? { commandId: "x", correlationId: "y" }));
    });
    const result = await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: false });
    expect(result).toBeUndefined();
    expect(calls).toBe(0);
    expect(runner.getSnapshot().busy.size).toBe(0);
    expect(runner.getSnapshot().announcement).toBeNull();
  });

  it("sends nothing for a runtime that cannot be verified, even when acknowledged", async () => {
    let calls = 0;
    const api = fakeApi((_, ids) => {
      calls += 1;
      return Promise.resolve(ok(ids ?? { commandId: "x", correlationId: "y" }));
    });
    const runner = createCommandRunner(counterIds());
    await startVerification({ runner, api, runtime: makeRuntime({ kind: "gemini-cli" }), acknowledged: true });
    await startVerification({ runner, api, runtime: makeRuntime({ lifecycle: "authentication_required" }), acknowledged: true });
    expect(calls).toBe(0);
  });
});

describe("startVerification", () => {
  it("runs once, locks the runtime while in flight, and announces success only for an ok result", async () => {
    const gate = deferred<CommandOutcome<RuntimeVerification>>();
    const seen: string[] = [];
    const runner = createCommandRunner(counterIds());
    const api = fakeApi((runtimeId, ids) => {
      seen.push(`${runtimeId}:${ids?.commandId ?? "none"}`);
      return gate.promise;
    });
    const first = startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    expect(runner.getSnapshot().busy.has(verifyKey(RUNTIME_ID))).toBe(true);
    expect(runner.getSnapshot().announcement).toMatchObject({ tone: "progress", key: verifyKey(RUNTIME_ID) });
    expect(runner.getSnapshot().announcement?.text).toContain("100 giây");

    const second = await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    expect(second).toBeUndefined();
    expect(seen).toEqual([`${RUNTIME_ID}:command-1`]);

    gate.resolve(ok({ commandId: "command-1", correlationId: "correlation-1" }));
    const result = await first;
    expect(result?.ok).toBe(true);
    expect(runner.getSnapshot().busy.size).toBe(0);
    const announcement = runner.getSnapshot().announcement;
    expect(announcement?.tone).toBe("ok");
    expect(announcement?.text).toContain("Bắt đầu phiên (start)");
    expect(announcement?.text).toContain("Chi phí ước tính: 0,012 USD");
  });

  it.each([
    [RUNTIME_ERROR_CODES.verificationInProgress, "đang chạy"],
    [RUNTIME_ERROR_CODES.verificationFailed, "không quan sát được khả năng nào"],
    [RUNTIME_ERROR_CODES.authRequired, "Đăng nhập bằng chính CLI"],
    [RUNTIME_ERROR_CODES.capabilityUnknown, "Chưa có cách kiểm chứng"],
  ])("maps %s to fixed Vietnamese text and never announces success", async (code, fragment) => {
    const runner = createCommandRunner(counterIds());
    const api = fakeApi((_, ids) => Promise.resolve(refused(ids ?? { commandId: "x", correlationId: "y" }, code)));
    const result = await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    expect(result?.ok).toBe(false);
    const announcement = runner.getSnapshot().announcement;
    expect(announcement?.tone).toBe("error");
    expect(announcement?.text).toContain(fragment);
    expect(announcement?.text).not.toContain("RAW");
    expect(runner.getSnapshot().busy.size).toBe(0);
  });

  it("keeps the same command id after an unknown outcome so a retry is a replay, not a second paid session", async () => {
    const ids: string[] = [];
    const runner = createCommandRunner(counterIds());
    let attempt = 0;
    const api = fakeApi((_, given) => {
      attempt += 1;
      ids.push(given?.commandId ?? "none");
      const used = given ?? { commandId: "x", correlationId: "y" };
      return Promise.resolve(attempt === 1 ? refused(used, "NETWORK", "network") : ok(used));
    });
    const first = await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    expect(first?.ok).toBe(false);
    expect(runner.getSnapshot().announcement?.text).toContain(UNKNOWN_OUTCOME_TEXT);
    await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    expect(ids).toEqual(["command-1", "command-1"]);
    expect(runner.getSnapshot().announcement?.tone).toBe("ok");
  });

  it("uses a fresh command id after a definitive refusal", async () => {
    const ids: string[] = [];
    const runner = createCommandRunner(counterIds());
    const api = fakeApi((_, given) => {
      ids.push(given?.commandId ?? "none");
      return Promise.resolve(refused(given ?? { commandId: "x", correlationId: "y" }, RUNTIME_ERROR_CODES.verificationFailed));
    });
    await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    await startVerification({ runner, api, runtime: makeRuntime(), acknowledged: true });
    expect(ids).toEqual(["command-1", "command-2"]);
  });
});

describe("verifyCapabilities api", () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const session = () => json({ ok: true, data: { csrfToken: "csrf-1", expiresAt: "2030-01-01T00:00:00.000Z" }, evidence: [] });

  it("posts runtime.verifyCapabilities with exactly {runtimeId, acknowledgeCost: true} and a long wait", async () => {
    const calls: { url: string; body: unknown; signal: AbortSignal | null | undefined }[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : "other";
      if (url === "/api/session") return Promise.resolve(session());
      calls.push({ url, body: JSON.parse(init?.body as string), signal: init?.signal });
      return Promise.resolve(json({ ok: true, data: VERIFICATION, evidence: [] }));
    };
    const api = createRuntimeApi(createApiClient({ fetch: fetchImpl }));
    const outcome = await api.verifyCapabilities(RUNTIME_ID, { commandId: "00000000-0000-4000-8000-0000000000c1", correlationId: "00000000-0000-4000-8000-0000000000c2" });
    expect(outcome.result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/commands/runtime.verifyCapabilities");
    expect(calls[0]?.body).toEqual({
      commandId: "00000000-0000-4000-8000-0000000000c1",
      correlationId: "00000000-0000-4000-8000-0000000000c2",
      payload: { runtimeId: RUNTIME_ID, acknowledgeCost: true },
    });
    expect(VERIFY_TIMEOUT_MS).toBeGreaterThan(100_000);
  });

  it("localizes the verification error codes instead of showing server text", async () => {
    const fetchImpl: typeof fetch = (input) => {
      const url = typeof input === "string" ? input : "other";
      if (url === "/api/session") return Promise.resolve(session());
      return Promise.resolve(
        json({ ok: false, error: { code: RUNTIME_ERROR_CODES.verificationInProgress, message: "RAW SERVER TEXT", source: "runtime.manager", retryable: true, correlationId: "00000000-0000-4000-8000-0000000000aa" } }, 409),
      );
    };
    const outcome = await createRuntimeApi(createApiClient({ fetch: fetchImpl })).verifyCapabilities(RUNTIME_ID);
    const result: ClientResult<RuntimeVerification> = outcome.result;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe(RUNTIME_ERROR_MESSAGES[RUNTIME_ERROR_CODES.verificationInProgress]);
    expect(result.error.message).not.toContain("RAW");
  });
});

describe("verify texts", () => {
  it("formats the estimated cost in Vietnamese notation and says when none was reported", () => {
    expect(formatUsd(0.0123)).toBe("0,012 USD");
    expect(formatUsd(0.005)).toBe("0,0050 USD");
    const withoutCost: RuntimeVerification = { ...VERIFICATION };
    delete (withoutCost as { costUsd?: number }).costUsd;
    expect(describeVerifySuccess("Claude Code", withoutCost)).toContain("runtime không báo");
  });

  it("lists only the observed capabilities as supported", () => {
    const partial: RuntimeVerification = {
      ...VERIFICATION,
      observed: ["start"],
      capabilities: { start: "supported", output: "unknown", stop: "unknown" },
    };
    const text = describeVerifySuccess("Claude Code", partial);
    expect(text).toContain("Bắt đầu phiên (start) được xác minh là hỗ trợ");
    expect(text).not.toContain("Đọc đầu ra");
    expect(text).not.toContain("Dừng phiên");
  });
});
