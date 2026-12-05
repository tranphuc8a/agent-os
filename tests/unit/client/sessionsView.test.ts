import { describe, expect, it } from "vitest";
import {
  RUNTIME_ERROR_CODES,
  SESSION_ERROR_CODES,
  SESSION_LIFECYCLES,
  SESSION_NAME_MAX_LENGTH,
  SESSION_PROMPT_MAX_LENGTH,
} from "../../../src/shared/contracts/index.js";
import {
  buildStartPayload,
  defaultRuntimeId,
  EMPTY_CREATE,
  PROJECT_REQUIRED_TEXT,
  PROMPT_TOO_LONG_TEXT,
  RUNTIME_REQUIRED_TEXT,
  withProject,
  withRuntime,
} from "../../../src/client/features/session-terminal/createForm.js";
import {
  agentsForRuntime,
  makeReferences,
  openTasks,
  taskProjectIds,
} from "../../../src/client/features/session-terminal/referenceData.js";
import {
  activityTime,
  checkMessage,
  checkSessionName,
  continueKey,
  describeFailureCode,
  describeLifecycle,
  describeStopOutcome,
  draftAfterSend,
  formatTime,
  isStreamLost,
  LIFECYCLE_FILTER_OPTIONS,
  MESSAGE_TOO_LONG_TEXT,
  NAME_INVALID_TEXT,
  NAME_REQUIRED_TEXT,
  NAME_TOO_LONG_TEXT,
  selectableRuntimes,
  sessionActions,
  sessionDetailPath,
  SESSION_ERROR_MESSAGES,
  sessionTitle,
  startKey,
  UNSUPPORTED_NATIVE_CONTROLS,
} from "../../../src/client/features/session-terminal/sessionsView.js";
import { projectLink, taskLink } from "../../../src/client/features/session-terminal/sessionLinks.js";
import { makeRuntime } from "./runtimeTestKit.js";
import { AGENT_ID, makeSession, PROJECT_ID, RUNTIME_ID, SESSION_ID, TASK_ID } from "./sessionsTestKit.js";

describe("lifecycle labels", () => {
  it("has a Vietnamese text label for every lifecycle, never the raw value", () => {
    expect(SESSION_LIFECYCLES.map((lifecycle) => describeLifecycle(lifecycle).label)).toEqual([
      "Đang tạo",
      "Đang chạy",
      "Đang chờ bạn",
      "Đã dừng",
      "Lỗi",
      "Đã hủy",
      "Đã lưu trữ",
    ]);
    expect(LIFECYCLE_FILTER_OPTIONS.map((option) => option.label)).toContain("Đang chờ bạn");
  });

  it("states that creating is not running", () => {
    expect(describeLifecycle("creating").description).toContain("Chưa có bằng chứng phiên đã chạy");
  });
});

describe("action locking by lifecycle", () => {
  it("allows sending only while waiting, with a reason otherwise", () => {
    for (const lifecycle of SESSION_LIFECYCLES) {
      const send = sessionActions(lifecycle).send;
      expect(send.enabled).toBe(lifecycle === "waiting");
      if (!send.enabled) expect(send.reason.length).toBeGreaterThan(10);
    }
    const ended = sessionActions("stopped").send;
    expect(ended.enabled ? "" : ended.reason).toContain("không thể tiếp tục");
  });

  it("allows stop only while running or waiting", () => {
    expect(SESSION_LIFECYCLES.filter((lifecycle) => sessionActions(lifecycle).stop.enabled)).toEqual(["running", "waiting"]);
  });

  it("allows archive only from stopped, failed or cancelled", () => {
    expect(SESSION_LIFECYCLES.filter((lifecycle) => sessionActions(lifecycle).archive.enabled)).toEqual([
      "stopped",
      "failed",
      "cancelled",
    ]);
  });

  it("always allows rename", () => {
    expect(SESSION_LIFECYCLES.every((lifecycle) => sessionActions(lifecycle).rename.enabled)).toBe(true);
  });

  it("lists fork/pause/resume as unsupported controls", () => {
    expect(UNSUPPORTED_NATIVE_CONTROLS.map((control) => control.key)).toEqual(["fork", "pause", "resume"]);
  });
});

describe("error messages", () => {
  it("maps every MOD-05 error code to fixed Vietnamese text", () => {
    for (const code of Object.values(SESSION_ERROR_CODES)) {
      const text = SESSION_ERROR_MESSAGES[code];
      expect(text, code).toBeDefined();
      expect(text, code).toMatch(/[ăâđêôơưáàảãạ]/i);
    }
    expect(SESSION_ERROR_MESSAGES[RUNTIME_ERROR_CODES.notFound]).toBeDefined();
  });

  it("explains the stop and resume outcomes the brief calls out", () => {
    expect(SESSION_ERROR_MESSAGES[SESSION_ERROR_CODES.stopFailed]).toContain("giữ nguyên");
    expect(SESSION_ERROR_MESSAGES[SESSION_ERROR_CODES.stopUnknown]).toContain("giữ nguyên");
    expect(SESSION_ERROR_MESSAGES[SESSION_ERROR_CODES.resumeUnavailable]).toContain("đã kết thúc");
    expect(SESSION_ERROR_MESSAGES[SESSION_ERROR_CODES.startCapabilityUnknown]).toContain("Kiểm chứng khả năng");
  });

  it("never echoes anything but fixed text for a failure code", () => {
    expect(describeFailureCode(undefined)).toBeUndefined();
    expect(describeFailureCode("SOMETHING_NEW")).toContain("chưa được ứng dụng nhận diện");
    expect(describeFailureCode(SESSION_ERROR_CODES.streamEnded)).toContain("kết thúc bất ngờ");
  });
});

describe("stop outcome text", () => {
  it("says stopped only for a real stopped lifecycle", () => {
    expect(describeStopOutcome({ lifecycle: "stopped" })).toContain("đã dừng");
    const other = describeStopOutcome({ lifecycle: "running" });
    expect(other).toContain("chưa ở trạng thái");
    expect(other).toContain("Đang chạy");
  });
});

describe("names, messages and drafts", () => {
  it("checks session names like the backend does", () => {
    expect(checkSessionName("  Phiên A  ")).toEqual({ ok: true, value: "Phiên A" });
    expect(checkSessionName("   ")).toEqual({ ok: false, message: NAME_REQUIRED_TEXT });
    expect(checkSessionName("x".repeat(SESSION_NAME_MAX_LENGTH + 1))).toEqual({ ok: false, message: NAME_TOO_LONG_TEXT });
    expect(checkSessionName("x".repeat(SESSION_NAME_MAX_LENGTH))).toMatchObject({ ok: true });
    expect(checkSessionName("a\nb")).toEqual({ ok: false, message: NAME_INVALID_TEXT });
  });

  it("refuses blank or oversize messages and sends the rest verbatim", () => {
    expect(checkMessage("  \n ").ok).toBe(false);
    expect(checkMessage("x".repeat(SESSION_PROMPT_MAX_LENGTH + 1))).toEqual({ ok: false, message: MESSAGE_TOO_LONG_TEXT });
    expect(checkMessage("  giữ khoảng trắng  ")).toEqual({ ok: true, value: "  giữ khoảng trắng  " });
  });

  it("keeps the draft unless the send succeeded", () => {
    expect(draftAfterSend("nội dung", false)).toBe("nội dung");
    expect(draftAfterSend("nội dung", true)).toBe("");
  });

  it("builds command keys that identify the intent including its payload", () => {
    expect(continueKey(SESSION_ID, "a")).not.toBe(continueKey(SESSION_ID, "b"));
    const base = { runtimeId: RUNTIME_ID, projectId: PROJECT_ID };
    expect(startKey(base)).toBe(startKey({ ...base }));
    expect(startKey(base)).not.toBe(startKey({ ...base, initialPrompt: "x" }));
  });
});

describe("titles, times and links", () => {
  it("falls back to a short id when the session has no name", () => {
    expect(sessionTitle(makeSession())).toBe("Phiên 11111111");
    expect(sessionTitle(makeSession({ name: "Sửa lỗi đăng nhập" }))).toBe("Sửa lỗi đăng nhập");
    expect(sessionTitle(makeSession({ name: "   " }))).toBe("Phiên 11111111");
  });

  it("uses the latest activity, else the last update", () => {
    expect(activityTime(makeSession())).toBe("2026-12-05T08:00:20.000Z");
    expect(activityTime(makeSession({ lastActivityAt: undefined }))).toBe("2026-12-05T08:00:10.000Z");
    expect(formatTime(undefined)).toBe("Chưa có");
    expect(formatTime("not a date")).toBe("Không xác định");
  });

  it("builds router targets on the existing pages' conventions", () => {
    expect(sessionDetailPath(SESSION_ID)).toBe(`/sessions?session=${SESSION_ID}`);
    expect(projectLink(PROJECT_ID)).toBe(`/projects?project=${PROJECT_ID}`);
    expect(taskLink(PROJECT_ID, TASK_ID)).toBe(`/tasks?project=${PROJECT_ID}&task=${TASK_ID}`);
  });

  it("recognises a lost stream only for reconnecting and resync states", () => {
    expect(isStreamLost("reconnecting")).toBe(true);
    expect(isStreamLost("needs-resync")).toBe(true);
    expect(isStreamLost("open")).toBe(false);
    expect(isStreamLost("connecting")).toBe(false);
  });
});

describe("create form", () => {
  const ready = new Set([RUNTIME_ID]);
  const filled = { ...EMPTY_CREATE, runtimeId: RUNTIME_ID, projectId: PROJECT_ID };

  it("requires a ready runtime and a project", () => {
    const result = buildStartPayload(EMPTY_CREATE, ready);
    expect(result).toEqual({ ok: false, errors: { runtimeId: RUNTIME_REQUIRED_TEXT, projectId: PROJECT_REQUIRED_TEXT } });
    expect(buildStartPayload({ ...filled, runtimeId: "other" }, ready)).toMatchObject({ ok: false });
  });

  it("sends optional links and the prompt only when chosen", () => {
    expect(buildStartPayload(filled, ready)).toEqual({ ok: true, payload: { runtimeId: RUNTIME_ID, projectId: PROJECT_ID } });
    expect(buildStartPayload({ ...filled, agentId: AGENT_ID, taskId: TASK_ID, prompt: "Chào" }, ready)).toEqual({
      ok: true,
      payload: { runtimeId: RUNTIME_ID, projectId: PROJECT_ID, agentId: AGENT_ID, taskId: TASK_ID, initialPrompt: "Chào" },
    });
    expect(buildStartPayload({ ...filled, prompt: "   " }, ready)).toEqual({ ok: true, payload: { runtimeId: RUNTIME_ID, projectId: PROJECT_ID } });
  });

  it("caps the prompt at 20000 characters", () => {
    expect(buildStartPayload({ ...filled, prompt: "x".repeat(SESSION_PROMPT_MAX_LENGTH) }, ready).ok).toBe(true);
    expect(buildStartPayload({ ...filled, prompt: "x".repeat(SESSION_PROMPT_MAX_LENGTH + 1) }, ready)).toEqual({
      ok: false,
      errors: { prompt: PROMPT_TOO_LONG_TEXT },
    });
  });

  it("preselects a runtime only when exactly one is ready", () => {
    const a = makeRuntime({ runtimeId: RUNTIME_ID, lifecycle: "ready" });
    const b = makeRuntime({ runtimeId: "b", lifecycle: "ready" });
    const c = makeRuntime({ runtimeId: "c", lifecycle: "unready" });
    expect(defaultRuntimeId([a, c])).toBe(RUNTIME_ID);
    expect(defaultRuntimeId([a, b])).toBe("");
    expect(defaultRuntimeId([c])).toBe("");
    expect(selectableRuntimes([a, b, c]).map((runtime) => runtime.runtimeId)).toEqual([RUNTIME_ID, "b"]);
  });

  it("drops an agent of another runtime and a task of another project", () => {
    const agents = [
      { agentId: AGENT_ID, runtimeId: RUNTIME_ID, lifecycle: "active", name: "A" },
      { agentId: "agent-2", runtimeId: "runtime-2", lifecycle: "active", name: "B" },
      { agentId: "agent-3", runtimeId: RUNTIME_ID, lifecycle: "disabled", name: "C" },
    ] as never[];
    expect(agentsForRuntime(agents, RUNTIME_ID).map((agent) => agent.agentId)).toEqual([AGENT_ID]);
    const values = { ...filled, agentId: AGENT_ID, taskId: TASK_ID };
    expect(withRuntime(values, RUNTIME_ID, agents).agentId).toBe(AGENT_ID);
    expect(withRuntime(values, "runtime-2", agents).agentId).toBe("");
    expect(withProject(values, PROJECT_ID).taskId).toBe(TASK_ID);
    expect(withProject(values, "project-2").taskId).toBe("");
  });

  it("offers only tasks that can still take a session", () => {
    const tasks = [
      { taskId: "1", lifecycle: "pending" },
      { taskId: "2", lifecycle: "completed" },
      { taskId: "3", lifecycle: "running" },
      { taskId: "4", lifecycle: "cancelled" },
    ] as never[];
    expect(openTasks(tasks).map((task) => task.taskId)).toEqual(["1", "3"]);
  });
});

describe("reference lookups", () => {
  it("names known entities and falls back to a short id", () => {
    const refs = makeReferences({
      runtimes: [makeRuntime({ runtimeId: RUNTIME_ID, name: "Claude Code" })],
      projects: [],
      agents: [],
      tasks: [],
    });
    expect(refs.runtime(RUNTIME_ID)).toEqual({ label: "Claude Code", known: true });
    expect(refs.project(PROJECT_ID)).toEqual({ label: "Project 9a8b7c6d", known: false });
    expect(refs.agent(AGENT_ID).label).toBe("Agent 5e4f4a3b");
    expect(refs.task(TASK_ID).label).toBe("Task 7c6d5e4f");
  });

  it("lists the projects whose tasks have to be read", () => {
    expect(
      taskProjectIds([
        { projectId: "b", taskId: "t1" },
        { projectId: "a", taskId: "t2" },
        { projectId: "a", taskId: "t3" },
        { projectId: "c" },
        { taskId: "t4" },
      ]),
    ).toEqual(["a", "b"]);
  });
});
