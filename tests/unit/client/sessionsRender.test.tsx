import type { ReactElement, ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { PAGES } from "../../../src/client/app/navigation.js";
import { INITIAL_SNAPSHOT } from "../../../src/client/features/events/eventStreamController.js";
import { CommandAnnouncement } from "../../../src/client/features/session-terminal/CommandAnnouncement.js";
import { CreateSessionForm, NO_PROJECT_TEXT, type Loadable } from "../../../src/client/features/session-terminal/CreateSessionForm.js";
import { EMPTY_CREATE } from "../../../src/client/features/session-terminal/createForm.js";
import { LifecycleTag } from "../../../src/client/features/session-terminal/LifecycleTag.js";
import { MessageComposer } from "../../../src/client/features/session-terminal/MessageComposer.js";
import { makeReferences } from "../../../src/client/features/session-terminal/referenceData.js";
import { LockedActionNotes, NativeControlsNote, SessionActionButtons } from "../../../src/client/features/session-terminal/SessionActionsBar.js";
import { SessionInfo } from "../../../src/client/features/session-terminal/SessionInfo.js";
import { SessionCard, sessionColumns } from "../../../src/client/features/session-terminal/SessionTable.js";
import { INVALID_ID_TEXT, SessionsPage } from "../../../src/client/features/session-terminal/SessionsPage.js";
import { StreamLostAlert } from "../../../src/client/features/session-terminal/StreamLostAlert.js";
import {
  OUTPUT_EMPTY_TEXT,
  OUTPUT_LOADING_TEXT,
  TerminalPanel,
  type TerminalPanelProps,
} from "../../../src/client/features/session-terminal/TerminalPanel.js";
import { INITIAL_OUTPUT_STATE, outputReducer } from "../../../src/client/features/session-terminal/outputBuffer.js";
import { NO_READY_RUNTIME_TEXT, STREAM_LOST_TEXT } from "../../../src/client/features/session-terminal/sessionsView.js";
import { makeRuntime } from "./runtimeTestKit.js";
import { AGENT_ID, makeLine, makeLines, makeSession, PROJECT_ID, RUNTIME_ID, SESSION_ID, TASK_ID } from "./sessionsTestKit.js";

const html = (node: ReactElement, url = "/sessions"): string =>
  renderToString(<StaticRouter location={url}>{node}</StaticRouter>).replaceAll("<!-- -->", "");
const noop = (): void => undefined;
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

const refs = makeReferences({
  runtimes: [makeRuntime({ runtimeId: RUNTIME_ID, name: "Claude Code" })],
  projects: [{ projectId: PROJECT_ID, name: "Dự án mẫu" } as never],
  agents: [{ agentId: AGENT_ID, name: "Người rà soát" } as never],
  tasks: [{ taskId: TASK_ID, title: "Sửa lỗi đăng nhập" } as never],
});

function terminal(lines = makeLines(1, 3), overrides: Partial<TerminalPanelProps> = {}): string {
  const state = outputReducer(INITIAL_OUTPUT_STATE, { type: "hydrate", lines, latest: lines.length });
  return html(
    <TerminalPanel
      state={state}
      phase="ready"
      error={null}
      working={false}
      follow
      onFollowChange={noop}
      onLoadOlder={noop}
      onLoadNewer={noop}
      onJumpToEnd={noop}
      onRetry={noop}
      {...overrides}
    />,
  );
}

describe("TerminalPanel", () => {
  it("is a labelled, focusable region that shows lines with word labels and sequence numbers", () => {
    const out = terminal([
      makeLine(1, { outputType: "stdout", text: "xin chào" }),
      makeLine(2, { outputType: "stderr", text: "cảnh báo" }),
      makeLine(3, { outputType: "state", text: "waiting" }),
      makeLine(4, { outputType: "error", text: "hỏng" }),
    ]);
    expect(out).toContain('role="region"');
    expect(out).toContain('aria-label="Output của phiên (văn bản thuần, chỉ đọc)"');
    expect(out).toContain('tabindex="0"');
    for (const label of ["stdout", "stderr", "trạng thái", "lỗi"]) expect(out).toContain(label);
    expect(out).toContain("xin chào");
    expect(out).toContain("Tự cuộn xuống cuối");
    expect(out).toContain("Đang hiển thị 4 dòng");
  });

  it("never announces output: no live region and no log role inside the terminal", () => {
    const out = terminal(makeLines(1, 50));
    expect(out).not.toContain("aria-live");
    expect(out).not.toContain('role="log"');
    expect(out).not.toContain('role="status"');
  });

  it("renders markup and ANSI escapes in output as inert text", () => {
    const out = terminal([
      makeLine(1, { text: '<script>alert("x")</script><img src=x onerror=alert(1)>' }),
      makeLine(2, { text: "\u001b[31mđỏ\u001b[0m" }),
    ]);
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("␛[31mđỏ");
    expect(out).not.toContain("\u001b");
    expect(out).not.toContain("<style");
  });

  it("marks truncated lines in words", () => {
    expect(terminal([makeLine(1, { truncated: true })])).toContain("đã cắt bớt");
    expect(terminal([makeLine(1)])).not.toContain("đã cắt bớt");
  });

  it("explains an empty or loading terminal instead of leaving it blank", () => {
    expect(terminal([])).toContain(OUTPUT_EMPTY_TEXT);
    expect(terminal([], { phase: "loading" })).toContain(OUTPUT_LOADING_TEXT);
    expect(OUTPUT_EMPTY_TEXT).toContain("không làm đổi trạng thái");
  });

  it("offers older and newer lines through the cursor with the amounts missing", () => {
    const older = html(
      <TerminalPanel
        state={outputReducer(INITIAL_OUTPUT_STATE, { type: "hydrate", lines: makeLines(101, 120), latest: 140 })}
        phase="ready"
        error={null}
        working={false}
        follow
        onFollowChange={noop}
        onLoadOlder={noop}
        onLoadNewer={noop}
        onJumpToEnd={noop}
        onRetry={noop}
      />,
    );
    expect(older).toContain("Tải thêm cũ hơn");
    expect(older).toContain("từ dòng 1 đến 100");
    expect(older).toContain("Còn 20 dòng mới chưa tải xong");
    expect(terminal(makeLines(1, 5))).not.toContain("Tải thêm cũ hơn");
  });

  it("shows jump-to-end controls only when detached from the tail", () => {
    const detached = { ...outputReducer(INITIAL_OUTPUT_STATE, { type: "hydrate", lines: makeLines(1, 5), latest: 9 }), detached: true };
    const out = html(
      <TerminalPanel
        state={detached}
        phase="ready"
        error={null}
        working={false}
        follow={false}
        onFollowChange={noop}
        onLoadOlder={noop}
        onLoadNewer={noop}
        onJumpToEnd={noop}
        onRetry={noop}
      />,
    );
    expect(out).toContain("Tải thêm mới hơn");
    expect(out).toContain("Về cuối");
  });

  it("reports a read failure with a fixed message and a retry button", () => {
    const out = terminal(makeLines(1, 2), { error: { kind: "network", message: "x", retryable: true } });
    expect(out).toContain('role="alert"');
    expect(out).toContain("Không đọc được output");
    expect(out).toContain("Thử lại");
  });
});

describe("MessageComposer", () => {
  const compose = (lifecycle: Parameters<typeof MessageComposer>[0]["lifecycle"], draft = "", busy = false) =>
    html(<MessageComposer lifecycle={lifecycle} draft={draft} onDraftChange={noop} busy={busy} onSend={noop} />);

  it("is usable only while waiting and mentions the shortcut", () => {
    const out = compose("waiting", "nội dung");
    expect(out).not.toMatch(/<textarea[^>]*disabled/);
    expect(out).toContain("Ctrl+Enter");
    expect(out).toContain("nội dung");
    expect(out).toContain("Gửi tin nhắn");
  });

  it("says why it is locked, in visible text, and keeps the typed draft", () => {
    for (const lifecycle of ["creating", "running", "stopped", "failed", "cancelled", "archived"] as const) {
      const out = compose(lifecycle, "bản nháp");
      expect(out, lifecycle).toMatch(/<textarea[^>]*disabled/);
      expect(out, lifecycle).toContain("Chưa gửi được tin nhắn");
      expect(out, lifecycle).toContain("bản nháp");
    }
    expect(compose("stopped")).toContain("không thể tiếp tục");
  });

  it("labels the box and counts characters", () => {
    const out = compose("waiting");
    expect(out).toContain("Tin nhắn gửi tiếp cho phiên");
    expect(out).toContain("0 / 20000");
  });
});

describe("session actions", () => {
  const bar = (lifecycle: Parameters<typeof LifecycleTag>[0]["lifecycle"]): string =>
    html(
      <>
        <SessionActionButtons session={{ lifecycle }} stopping={false} archiving={false} onRename={noop} onStop={noop} onArchive={noop} onReload={noop} />
        <LockedActionNotes session={{ lifecycle }} />
      </>,
    );

  it("disables stop and archive with a written reason when the lifecycle does not allow them", () => {
    const out = bar("stopped");
    expect(out).toContain("Đổi tên");
    expect(out).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Dừng/s);
    expect(out).toContain("Phiên không còn chạy nên không cần dừng.");
    expect(out).not.toContain("Chỉ lưu trữ được phiên đã dừng");
    const running = bar("running");
    expect(running).toContain("Chỉ lưu trữ được phiên đã dừng, lỗi hoặc đã hủy");
  });

  it("lists fork, pause and resume as unsupported, disabled controls", () => {
    const out = html(<NativeControlsNote />);
    for (const label of ["Fork", "Tạm dừng", "Tiếp tục (resume)"]) expect(out).toContain(`${label} — Chưa hỗ trợ/chưa xác minh`);
    expect(count(out, "disabled")).toBeGreaterThanOrEqual(3);
  });
});

describe("status text", () => {
  it("shows the lifecycle as a text label, as a polite status region when live", () => {
    expect(html(<LifecycleTag lifecycle="waiting" />)).toContain("Đang chờ bạn");
    expect(html(<LifecycleTag lifecycle="waiting" />)).not.toContain('role="status"');
    const live = html(<LifecycleTag lifecycle="creating" live />);
    expect(live).toContain('role="status"');
    expect(live).toContain("Trạng thái: Đang tạo");
  });

  it("keeps command results in two always-mounted live regions", () => {
    const idle = html(<CommandAnnouncement announcement={null} />);
    expect(idle).toContain('aria-live="polite"');
    expect(idle).toContain('role="alert"');
    const failed = html(<CommandAnnouncement announcement={{ tone: "error", text: "Không thể dừng phiên: X", key: "stop:1" }} />);
    expect(failed).toMatch(/role="alert"[^>]*>Không thể dừng phiên: X/);
    const ok = html(<CommandAnnouncement announcement={{ tone: "ok", text: "Đã lưu trữ phiên.", key: "archive:1" }} />);
    expect(ok).toMatch(/aria-live="polite"[^>]*>Đã lưu trữ phiên\./);
  });

  it("tells the user the stream is down without touching the lifecycle", () => {
    const lost = html(<StreamLostAlert status="reconnecting" onReload={noop} />);
    expect(lost).toContain(STREAM_LOST_TEXT);
    expect(lost).toContain("Nạp lại");
    expect(lost).toContain("không có nghĩa phiên đã dừng");
    expect(html(<StreamLostAlert status="needs-resync" onReload={noop} />)).toContain(STREAM_LOST_TEXT);
    expect(html(<StreamLostAlert status="open" onReload={noop} />)).toBe("");
  });
});

describe("session facts and list rows", () => {
  const session = makeSession({ lifecycle: "waiting", name: "Phiên của tôi", taskId: TASK_ID, agentId: AGENT_ID });

  it("links the project, task and agent and names the runtime", () => {
    const out = html(<SessionInfo session={session} refs={refs} />);
    expect(out).toContain("Claude Code");
    expect(out).toContain(`href="/projects?project=${PROJECT_ID}"`);
    expect(out).toContain(`href="/tasks?project=${PROJECT_ID}&amp;task=${TASK_ID}"`);
    expect(out).toContain('href="/agents"');
    expect(out).toContain("Dự án mẫu");
    expect(out).toContain("Sửa lỗi đăng nhập");
    expect(out).toContain("Bằng chứng trạng thái (1)");
  });

  it("explains a failed session from its stable failure code", () => {
    const out = html(<SessionInfo session={makeSession({ lifecycle: "failed", failureCode: "SESSION_BACKEND_RESTARTED" })} refs={refs} />);
    expect(out).toContain("Ứng dụng đã khởi động lại");
  });

  it("renders a card with name link, lifecycle label, links and last activity", () => {
    const out = html(<SessionCard session={session} refs={refs} />);
    expect(out).toContain(`href="/sessions?session=${SESSION_ID}"`);
    expect(out).toContain("Phiên của tôi");
    expect(out).toContain("Đang chờ bạn");
    expect(out).toContain("Dự án mẫu");
    expect(out).toContain('dateTime="2026-12-05T08:00:20.000Z"');
  });

  it("uses a short id when the session has no name and 'Không liên kết' for missing links", () => {
    const out = html(<SessionCard session={makeSession()} refs={refs} />);
    expect(out).toContain("Phiên 11111111");
    expect(count(out, "Không liên kết")).toBe(2);
  });

  it("has table columns for name, status, runtime, project, task, agent and activity, with the secondary ones tablet-hidden", () => {
    const columns = sessionColumns(refs);
    expect(columns.map((column) => column.title)).toEqual(["Phiên", "Trạng thái", "Runtime", "Project", "Task", "Agent", "Hoạt động gần nhất"]);
    expect(columns.filter((column) => column.responsive !== undefined).map((column) => column.title)).toEqual(["Task", "Agent"]);
    const lifecycleCell = columns[1]?.render as ((value: unknown, row: unknown, index: number) => ReactNode) | undefined;
    expect(html(<>{lifecycleCell?.(undefined, session, 0)}</>)).toContain("Đang chờ bạn");
  });
});

describe("CreateSessionForm", () => {
  const loaded = <T,>(data: T): Loadable<T> => ({ phase: "ready", data, error: null });
  const form = (runtimes: Loadable<ReturnType<typeof makeRuntime>[]>, projects = loaded([{ projectId: PROJECT_ID, name: "Dự án mẫu", lifecycle: "active" } as never])): string =>
    html(
      <CreateSessionForm
        values={{ ...EMPTY_CREATE, runtimeId: RUNTIME_ID }}
        onChange={noop}
        errors={{}}
        runtimes={runtimes}
        projects={projects}
        agents={[]}
        tasks={loaded([])}
        onSubmit={noop}
        onRetryRuntimes={noop}
      />,
    );

  it("explains a missing ready runtime and links to the Runtime page with the next step", () => {
    const out = form(loaded([makeRuntime({ lifecycle: "unready" }), makeRuntime({ runtimeId: "x", lifecycle: "discovered" })]));
    expect(out).toContain(NO_READY_RUNTIME_TEXT);
    expect(out).toContain("Kiểm chứng khả năng");
    expect(out).toContain('href="/runtimes"');
    expect(out).not.toContain("<form");
  });

  it("offers a form with labelled required runtime and project fields and a counted prompt", () => {
    const out = form(loaded([makeRuntime({ lifecycle: "ready", name: "Claude Code" })]));
    expect(out).toContain("<form");
    for (const label of ["Runtime", "Project", "Agent (tùy chọn)", "Task (tùy chọn)", "Prompt khởi đầu (tùy chọn)"]) expect(out).toContain(label);
    expect(out).toContain('for="st-create-runtime"');
    expect(out).toContain("0 / 20000");
    expect(out).toContain("Đang tạo");
    expect(out).toContain("Chưa chạy xong khi vừa tạo xong");
  });

  it("asks for a project first when none exists", () => {
    const out = form(loaded([makeRuntime({ lifecycle: "ready" })]), loaded([]));
    expect(out).toContain(NO_PROJECT_TEXT);
    expect(out).toContain('href="/projects"');
  });

  it("does not claim a runtime is ready while loading or after a failed load", () => {
    expect(form({ phase: "loading", data: null, error: null })).toContain("Đang tải danh sách runtime");
    const failed = form({ phase: "error", data: null, error: { kind: "network", message: "x", retryable: true } });
    expect(failed).toContain("Không tải được danh sách runtime");
    expect(failed).toContain("Thử lại");
  });
});

describe("SessionsPage", () => {
  const page = (url: string): string =>
    html(<SessionsPage stream={INITIAL_SNAPSHOT} />, url);

  it("renders the list screen with its title, create action and a loading state first", () => {
    const out = page("/sessions");
    expect(out).toContain("Phiên làm việc (Sessions)");
    expect(out).toContain("Tạo phiên");
    expect(out).toContain("Đang tải danh sách phiên…");
    expect(out).toContain('for="st-filter-lifecycle"');
    expect(count(out, "<h1")).toBe(1);
    expect(out).not.toContain("<style");
  });

  it("renders the detail screen for a valid id and refuses an invalid one without calling the backend", () => {
    const detail = page(`/sessions?session=${SESSION_ID}`);
    expect(detail).toContain("Đang tải phiên…");
    expect(detail).toContain("Sessions</a>");
    expect(page("/sessions?session=../../etc/passwd")).toContain(INVALID_ID_TEXT);
  });

  it("is a real page in the app shell, no longer marked as not implemented", () => {
    expect(PAGES.find((candidate) => candidate.id === "sessions")?.placeholder).toBe(false);
    const out = renderToString(
      <StaticRouter location="/sessions">
        <AppRoutes />
      </StaticRouter>,
    ).replaceAll("<!-- -->", "");
    expect(out).toContain("Phiên làm việc (Sessions)");
    expect(count(out, "<h1")).toBe(1);
    expect(out).not.toContain("Sẽ hiển thị vòng đời session");
  });
});
