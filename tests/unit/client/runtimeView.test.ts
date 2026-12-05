import { describe, expect, it } from "vitest";
import {
  RUNTIME_ERROR_CODES,
  RUNTIME_KINDS,
  RUNTIME_LIFECYCLES,
  RUNTIME_PATH_MAX_LENGTH,
} from "../../../src/shared/contracts/index.js";
import { MESSAGES } from "../../../src/client/api/client.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import {
  buildRegisterInput,
  CAPABILITIES_ALL_VERIFIED_TEXT,
  CAPABILITY_BLOCKS_START_TEXT,
  describeCapability,
  describeError,
  describeLifecycle,
  describeReason,
  DISCOVER_KEY,
  EMPTY_REGISTER,
  INITIAL_RECONNECT_TRACKER,
  isListCommandBusy,
  isPathErrorCode,
  isRegisterBusy,
  isRuntimeKind,
  KIND_LABELS,
  latestRuntimeEventSeq,
  PATH_INVALID_TEXT,
  PATH_REQUIRED_TEXT,
  PATH_TOO_LONG_TEXT,
  probeKey,
  registerKey,
  RUNTIME_ERROR_MESSAGES,
  sortRuntimes,
  summarizeCapabilities,
  summarizeDiscovery,
  trackReconnect,
} from "../../../src/client/features/runtime/runtimeView.js";
import { makeReport, makeRuntime, OTHER_RUNTIME_ID } from "./runtimeTestKit.js";

const VIETNAMESE_LIFECYCLE_LABELS = {
  ready: "Sẵn sàng",
  unready: "Chưa sẵn sàng",
  not_installed: "Chưa cài",
  authentication_required: "Cần đăng nhập",
  unknown: "Chưa xác minh",
  error: "Lỗi",
  disabled: "Tắt",
  registered: "Đã đăng ký",
  discovered: "Đã phát hiện",
  unregistered: "Chưa đăng ký",
} as const;

describe("lifecycle labels", () => {
  it("has a fixed Vietnamese label for every lifecycle of the contract", () => {
    expect(Object.keys(VIETNAMESE_LIFECYCLE_LABELS).sort()).toEqual([...RUNTIME_LIFECYCLES].sort());
    for (const lifecycle of RUNTIME_LIFECYCLES) {
      expect(describeLifecycle(lifecycle).label).toBe(VIETNAMESE_LIFECYCLE_LABELS[lifecycle]);
    }
  });

  it("only `ready` is tonally positive and every label is non-empty text with an icon", () => {
    for (const lifecycle of RUNTIME_LIFECYCLES) {
      const view = describeLifecycle(lifecycle);
      expect(view.label.length).toBeGreaterThan(0);
      expect(view.icon.length).toBeGreaterThan(0);
      expect(view.description.length).toBeGreaterThan(10);
      expect(view.tone === "ok").toBe(lifecycle === "ready");
    }
  });

  it("tells a discovered or registered runtime that it has not been checked yet", () => {
    expect(describeLifecycle("discovered").description).toContain("Chưa được kiểm tra");
    expect(describeLifecycle("registered").description).toContain("Chưa được kiểm tra");
  });
});

describe("capability labels", () => {
  it("words each state in text and never words unknown as supported", () => {
    expect(describeCapability("supported").label).toBe("Đã xác minh hỗ trợ");
    expect(describeCapability("unsupported").label).toBe("Không hỗ trợ (đã xác minh)");
    expect(describeCapability("unknown").label).toBe("Chưa xác minh");
    expect(describeCapability("unknown").tone).toBe("unknown");
    expect(describeCapability("unknown").label).not.toMatch(/hỗ trợ/);
  });

  it("summarizes: only three verified capabilities remove the cannot-start warning", () => {
    expect(summarizeCapabilities(makeReport({ start: "supported", output: "supported", stop: "supported" }))).toEqual({
      allSupported: true,
      text: CAPABILITIES_ALL_VERIFIED_TEXT,
    });
    const unknown = summarizeCapabilities(makeReport({ start: "supported", output: "unknown", stop: "unknown" }));
    expect(unknown.allSupported).toBe(false);
    expect(unknown.text).toContain(CAPABILITY_BLOCKS_START_TEXT);
    expect(unknown.text).toContain("Chưa xác minh: đọc đầu ra, dừng.");
    const mixed = summarizeCapabilities(makeReport({ start: "supported", output: "unsupported", stop: "unknown" }));
    expect(mixed.text).toContain("Không hỗ trợ (đã xác minh): đọc đầu ra.");
    expect(mixed.text).toContain("Chưa xác minh: dừng.");
  });
});

describe("reasons and errors", () => {
  it("maps every MOD-01 reason code to fixed Vietnamese text with a next action, never the server text", () => {
    const codes = [
      RUNTIME_ERROR_CODES.notInstalled,
      RUNTIME_ERROR_CODES.shimUnsupported,
      RUNTIME_ERROR_CODES.pathNotFound,
      RUNTIME_ERROR_CODES.pathNotAbsolute,
      RUNTIME_ERROR_CODES.pathNotFile,
      RUNTIME_ERROR_CODES.pathNotAllowed,
      RUNTIME_ERROR_CODES.accessDenied,
      RUNTIME_ERROR_CODES.authRequired,
      RUNTIME_ERROR_CODES.probeFailed,
      RUNTIME_ERROR_CODES.capabilityUnknown,
      RUNTIME_ERROR_CODES.capabilityUnsupported,
      RUNTIME_ERROR_CODES.reprobeRequired,
    ];
    for (const code of codes) {
      const view = describeReason({ code, message: "English server text /home/someone/secret", nextAction: "English next" });
      expect(view.code).toBe(code);
      expect(view.message).not.toContain("English");
      expect(view.message).not.toContain("/home");
      expect(view.nextAction).not.toContain("English");
      expect(view.message.length).toBeGreaterThan(10);
      expect(view.nextAction.length).toBeGreaterThan(10);
    }
  });

  it("falls back to a generic text for an unknown reason code and keeps the code visible", () => {
    const view = describeReason({ code: "SOMETHING_NEW", message: "Raw server text" });
    expect(view.code).toBe("SOMETHING_NEW");
    expect(view.message).not.toContain("Raw");
    expect(view.nextAction).toContain("Kiểm tra");
  });

  it("has fixed command error messages that never repeat a path", () => {
    for (const code of [
      RUNTIME_ERROR_CODES.notFound,
      RUNTIME_ERROR_CODES.pathNotAbsolute,
      RUNTIME_ERROR_CODES.pathNotAllowed,
      RUNTIME_ERROR_CODES.shimUnsupported,
      RUNTIME_ERROR_CODES.eventConflict,
      "VALIDATION_FAILED",
    ]) {
      const text = RUNTIME_ERROR_MESSAGES[code];
      expect(text, code).toBeDefined();
      expect(text).not.toMatch(/(^|\s)\/\w|[A-Za-z]:\\/);
    }
  });

  it("routes path-related register failures next to the input", () => {
    expect(isPathErrorCode(RUNTIME_ERROR_CODES.pathNotAbsolute)).toBe(true);
    expect(isPathErrorCode(RUNTIME_ERROR_CODES.shimUnsupported)).toBe(true);
    expect(isPathErrorCode(RUNTIME_ERROR_CODES.pathNotAllowed)).toBe(true);
    expect(isPathErrorCode(RUNTIME_ERROR_CODES.notFound)).toBe(false);
    expect(isPathErrorCode("VALIDATION_FAILED")).toBe(false);
    expect(isPathErrorCode(undefined)).toBe(false);
  });

  it("shows launch instructions for a missing session and the fixed message otherwise", () => {
    expect(describeError({ kind: "session_required", message: MESSAGES.session_required, retryable: false })).toBe(
      MISSING_SESSION_TEXT,
    );
    expect(describeError({ kind: "network", message: MESSAGES.network, retryable: true })).toBe(MESSAGES.network);
  });
});

describe("register input", () => {
  it("rejects an empty or blank path and an over-long path", () => {
    expect(buildRegisterInput(EMPTY_REGISTER)).toEqual({ ok: false, message: PATH_REQUIRED_TEXT });
    expect(buildRegisterInput({ kind: "gemini-cli", executablePath: "   " })).toEqual({ ok: false, message: PATH_REQUIRED_TEXT });
    expect(buildRegisterInput({ kind: "gemini-cli", executablePath: "/".padEnd(RUNTIME_PATH_MAX_LENGTH + 1, "a") })).toEqual({
      ok: false,
      message: PATH_TOO_LONG_TEXT,
    });
    expect(buildRegisterInput({ kind: "gemini-cli", executablePath: "/bin/gem\0ini" })).toEqual({
      ok: false,
      message: PATH_INVALID_TEXT,
    });
  });

  it("trims the path and keeps the kind; absoluteness stays the backend's decision", () => {
    expect(buildRegisterInput({ kind: "antigravity-cli", executablePath: "  /opt/agy \n" })).toEqual({
      ok: true,
      value: { kind: "antigravity-cli", executablePath: "/opt/agy" },
    });
    expect(buildRegisterInput({ kind: "claude-code", executablePath: "relative/claude" }).ok).toBe(true);
  });

  it("knows exactly the contract's runtime kinds", () => {
    for (const kind of RUNTIME_KINDS) {
      expect(isRuntimeKind(kind)).toBe(true);
      expect(KIND_LABELS[kind].length).toBeGreaterThan(0);
    }
    expect(isRuntimeKind("codex")).toBe(false);
  });
});

describe("list helpers", () => {
  it("sorts by kind order, then path, then id", () => {
    const entries = [
      { runtime: makeRuntime({ runtimeId: OTHER_RUNTIME_ID, kind: "antigravity-cli", name: "Antigravity CLI" }) },
      { runtime: makeRuntime({ runtimeId: "00000000-0000-4000-8000-000000000002", executablePath: "/b/claude" }) },
      { runtime: makeRuntime({ runtimeId: "00000000-0000-4000-8000-000000000001", executablePath: "/a/claude" }) },
      { runtime: makeRuntime({ runtimeId: "00000000-0000-4000-8000-000000000003", kind: "gemini-cli", name: "Gemini CLI" }) },
    ];
    expect(sortRuntimes(entries).map((entry) => entry.runtime.kind + (entry.runtime.executablePath ?? ""))).toEqual([
      "claude-code/a/claude",
      "claude-code/b/claude",
      "gemini-cli/opt/tools/claude",
      "antigravity-cli/opt/tools/claude",
    ]);
  });

  it("summarizes a discovery by what was found and what is missing", () => {
    const text = summarizeDiscovery([
      makeRuntime(),
      makeRuntime({ runtimeId: OTHER_RUNTIME_ID, lifecycle: "not_installed" }),
      makeRuntime({ runtimeId: "00000000-0000-4000-8000-000000000004", lifecycle: "not_installed" }),
    ]);
    expect(text).toContain("1 runtime tìm thấy");
    expect(text).toContain("2 chưa cài");
  });

  it("tells which commands block which buttons", () => {
    expect(isListCommandBusy(new Set())).toBe(false);
    expect(isListCommandBusy(new Set([probeKey(OTHER_RUNTIME_ID)]))).toBe(false);
    expect(isListCommandBusy(new Set([DISCOVER_KEY]))).toBe(true);
    const key = registerKey({ kind: "claude-code", executablePath: "/x/claude" });
    expect(isListCommandBusy(new Set([key]))).toBe(true);
    expect(isRegisterBusy(new Set([key]))).toBe(true);
    expect(isRegisterBusy(new Set([DISCOVER_KEY]))).toBe(false);
  });
});

describe("event refresh", () => {
  const event = (seq: number, overrides: Partial<{ eventType: string; source: string; entityType: string }> = {}) => ({
    seq,
    eventType: "RuntimeProbed",
    source: "runtime.manager",
    entityType: "runtime",
    ...overrides,
  });

  it("takes the highest seq of runtime.manager runtime events only", () => {
    expect(latestRuntimeEventSeq([])).toBe(0);
    expect(
      latestRuntimeEventSeq([
        event(4),
        event(9, { eventType: "RuntimeCapabilityRecorded" }),
        event(12, { source: "agents.registry" }),
        event(15, { entityType: "agent" }),
        event(20, { eventType: "ProjectCreated" }),
      ]),
    ).toBe(9);
  });

  it("counts a return to open only after the stream had been open before", () => {
    let tracker = INITIAL_RECONNECT_TRACKER;
    tracker = trackReconnect(tracker, "connecting");
    tracker = trackReconnect(tracker, "open");
    expect(tracker.reconnects).toBe(0);
    tracker = trackReconnect(tracker, "open");
    expect(tracker.reconnects).toBe(0);
    tracker = trackReconnect(tracker, "reconnecting");
    tracker = trackReconnect(tracker, "open");
    expect(tracker.reconnects).toBe(1);
    tracker = trackReconnect(tracker, "needs-resync");
    tracker = trackReconnect(tracker, "connecting");
    tracker = trackReconnect(tracker, "open");
    expect(tracker.reconnects).toBe(2);
  });
});
