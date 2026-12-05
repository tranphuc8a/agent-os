import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { MESSAGES } from "../../../src/client/api/client.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import { CapabilityPanel } from "../../../src/client/features/runtime/CapabilityPanel.js";
import { KIND_OPTIONS, RegisterForm } from "../../../src/client/features/runtime/RegisterForm.js";
import { VerifyDialogBody } from "../../../src/client/features/runtime/VerifyDialog.js";
import { NO_PATH_TEXT, NO_VERSION_TEXT, RuntimeCard } from "../../../src/client/features/runtime/RuntimeCard.js";
import {
  EMPTY_TEXT,
  LOADING_TEXT,
  RuntimeListBody,
  STALE_ERROR_TEXT,
} from "../../../src/client/features/runtime/RuntimesPage.js";
import {
  CAPABILITIES_UNAVAILABLE_TEXT,
  CAPABILITY_BLOCKS_START_TEXT,
  EMPTY_REGISTER,
  probeKey,
  REAL_SESSION_VERIFY_NOTE,
} from "../../../src/client/features/runtime/runtimeView.js";
import {
  NO_VERIFIER_TEXT,
  VERIFY_ACK_LABEL,
  VERIFY_COST_WARNING,
  verifyKey,
} from "../../../src/client/features/runtime/verifyFlow.js";
import type { LoadState } from "../../../src/client/features/projects/loadState.js";
import type { Announcement } from "../../../src/client/features/runtime/commandRunner.js";
import type { RuntimeEntry } from "../../../src/client/features/runtime/runtimeApi.js";
import { makeEntry, makeReport, OTHER_RUNTIME_ID, RUNTIME_ID } from "./runtimeTestKit.js";

const html = (node: React.ReactElement): string => renderToString(node).replaceAll("<!-- -->", "");
const noop = (): void => undefined;

function card(
  entry: RuntimeEntry,
  overrides: { probing?: boolean; blocked?: boolean; verifying?: boolean; verifyMessage?: Announcement | null } = {},
): string {
  return html(
    <RuntimeCard
      runtime={entry.runtime}
      capabilities={entry.capabilities}
      probing={overrides.probing ?? false}
      blocked={overrides.blocked ?? false}
      verifying={overrides.verifying ?? false}
      verifyMessage={overrides.verifyMessage ?? null}
      onProbe={noop}
      onVerify={noop}
    />,
  );
}

const count = (text: string, part: string): number => text.split(part).length - 1;

describe("RuntimeCard", () => {
  it("shows kind, text lifecycle label, version, selectable path, last check and a probe button", () => {
    const out = card(makeEntry({ lifecycle: "discovered" }));
    expect(out).toContain("<h3");
    expect(out).toContain("Claude Code");
    expect(out).toContain("<span>Đã phát hiện</span>");
    expect(out).toContain("2.1.332");
    expect(out).toMatch(/<code class="runtime-path">\/opt\/tools\/claude<\/code>/);
    expect(out).toContain('<time dateTime="2026-12-05T08:00:00.000Z"');
    expect(out).toContain("Tự phát hiện");
    expect(out).toContain('aria-label="Kiểm tra Claude Code (mã 6b8f2c1e)"');
    expect(out).toContain("Chưa được kiểm tra");
    expect(out).toContain("Bằng chứng trạng thái (1)");
    expect(out).toContain('id="runtime-6b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b-verify"');
    expect(out).toContain("Kiểm chứng khả năng");
  });

  it("shows reason in Vietnamese with its next action when the runtime is not ready, not the server text", () => {
    const out = card(
      makeEntry({
        lifecycle: "authentication_required",
        reason: { code: "RUNTIME_AUTH_REQUIRED", message: "The runtime is not logged in.", nextAction: "Log in with the CLI" },
      }),
    );
    expect(out).toContain("Cần đăng nhập");
    expect(out).toContain("Lý do:");
    expect(out).toContain("Bước tiếp theo:");
    expect(out).toContain("RUNTIME_AUTH_REQUIRED");
    expect(out).toContain("Đăng nhập bằng chính CLI");
    expect(out).not.toContain("The runtime is not logged in");
    expect(out).not.toContain("Log in with the CLI");
  });

  it("shows no reason block for a ready runtime and states a missing path and version in words", () => {
    const ready = card(
      makeEntry(
        {
          lifecycle: "ready",
          reason: { code: "RUNTIME_CAPABILITY_UNKNOWN", message: "stale", nextAction: "stale" },
        },
        makeReport({ start: "supported", output: "supported", stop: "supported" }),
      ),
    );
    expect(ready).toContain("Sẵn sàng");
    expect(ready).not.toContain("Lý do:");
    const missing = card(
      makeEntry({ lifecycle: "not_installed", executablePath: undefined, installedVersion: undefined }),
    );
    expect(missing).toContain("Chưa cài");
    expect(missing).toContain(NO_PATH_TEXT);
    expect(missing).toContain(NO_VERSION_TEXT);
    expect(missing).not.toContain("runtime-path");
  });

  it("marks the probe button aria-disabled with a busy label while probing, and while another command runs", () => {
    const probing = card(makeEntry(), { probing: true });
    expect(probing).toContain("Đang kiểm tra…");
    expect(probing).toContain('aria-label="Đang kiểm tra Claude Code (mã 6b8f2c1e)"');
    expect(count(probing, 'aria-disabled="true"')).toBe(2);
    expect(count(card(makeEntry(), { blocked: true }), 'aria-disabled="true"')).toBe(2);
    const idle = card(makeEntry());
    expect(count(idle, 'aria-disabled="false"')).toBe(2);
    expect(idle).not.toContain('aria-disabled="true"');
  });

  it("shows a Claude Code verify button with the real-session wording and no stale result text", () => {
    const out = card(makeEntry());
    expect(out).toContain('aria-label="Kiểm chứng khả năng Claude Code (mã 6b8f2c1e)"');
    expect(out).not.toContain("Đang kiểm chứng");
  });

  it("locks the verify button and says in words that the real session is running", () => {
    const out = card(makeEntry(), { verifying: true });
    expect(out).toContain('aria-label="Đang kiểm chứng Claude Code (mã 6b8f2c1e)"');
    expect(out).toContain("Đang kiểm chứng…");
    expect(out).toContain("tối đa khoảng 100 giây");
    expect(count(out, 'aria-disabled="true"')).toBe(2);
  });

  it("keeps the verify result on the card, as a live region, and never as success for a refusal", () => {
    const ok = card(makeEntry(), { verifyMessage: { tone: "ok", text: "Đã kiểm chứng Claude Code: bắt đầu.", key: verifyKey(RUNTIME_ID) } });
    expect(ok).toContain("Đã kiểm chứng Claude Code: bắt đầu.");
    expect(ok).toContain('role="status" aria-live="polite"');
    const failed = card(makeEntry(), { verifyMessage: { tone: "error", text: "Không thể kiểm chứng Claude Code: lỗi", key: verifyKey(RUNTIME_ID) } });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Không thể kiểm chứng Claude Code: lỗi");
  });

  it("offers no verify button for Gemini and Antigravity, only the explanation (ADR 0009)", () => {
    for (const kind of ["gemini-cli", "antigravity-cli"] as const) {
      const out = card(makeEntry({ kind, name: kind, lifecycle: "unready" }));
      expect(out).not.toContain('-verify"');
      expect(out).not.toContain("Kiểm chứng khả năng");
      expect(out).toContain(NO_VERIFIER_TEXT);
    }
  });

  it("explains instead of offering the verify button when the lifecycle does not allow it", () => {
    const login = card(makeEntry({ lifecycle: "authentication_required" }));
    expect(login).not.toContain('-verify"');
    expect(login).toContain("Cần đăng nhập Claude Code");
    const missing = card(makeEntry({ lifecycle: "not_installed", executablePath: undefined }));
    expect(missing).not.toContain('-verify"');
    expect(missing).toContain("Chưa cài runtime nên chưa thể kiểm chứng.");
  });
});

describe("CapabilityPanel", () => {
  it("labels start/output/stop in words and warns that unverified means no session start", () => {
    const entry = makeEntry();
    const out = html(<CapabilityPanel runtimeId={RUNTIME_ID} load={entry.capabilities} />);
    expect(out).toContain("Bắt đầu phiên (start)");
    expect(out).toContain("Đọc đầu ra (output)");
    expect(out).toContain("Dừng phiên (stop)");
    expect(count(out, "<span>Chưa xác minh</span>")).toBe(3);
    expect(out).not.toContain("Đã xác minh hỗ trợ");
    expect(out).toContain(CAPABILITY_BLOCKS_START_TEXT);
    expect(out).toContain("Bằng chứng khả năng (1)");
    expect(out).toContain("Chưa rõ");
  });

  it("shows each state separately and drops the warning only when all three are verified", () => {
    const mixed = html(
      <CapabilityPanel
        runtimeId={RUNTIME_ID}
        load={makeEntry({}, makeReport({ start: "supported", output: "unsupported", stop: "unknown" })).capabilities}
      />,
    );
    expect(mixed).toContain("Đã xác minh hỗ trợ");
    expect(mixed).toContain("Không hỗ trợ (đã xác minh)");
    expect(mixed).toContain("<span>Chưa xác minh</span>");
    expect(mixed).toContain(CAPABILITY_BLOCKS_START_TEXT);
    const all = html(
      <CapabilityPanel
        runtimeId={RUNTIME_ID}
        load={makeEntry({}, makeReport({ start: "supported", output: "supported", stop: "supported" })).capabilities}
      />,
    );
    expect(all).not.toContain(CAPABILITY_BLOCKS_START_TEXT);
    expect(count(all, "Đã xác minh hỗ trợ")).toBe(3);
  });

  it("never shows a failed capability load as supported", () => {
    const out = html(
      <CapabilityPanel
        runtimeId={RUNTIME_ID}
        load={{ status: "error", error: { kind: "network", message: MESSAGES.network, retryable: true } }}
      />,
    );
    expect(out).toContain(CAPABILITIES_UNAVAILABLE_TEXT);
    expect(out).not.toContain("Đã xác minh hỗ trợ");
    expect(count(out, "<span>Chưa xác minh</span>")).toBe(3);
  });
});

describe("RuntimeListBody", () => {
  const body = (state: LoadState<RuntimeEntry[]>, busy: string[] = []) =>
    html(<RuntimeListBody state={state} busy={new Set(busy)} onProbe={noop} onVerify={noop} onRetry={noop} />);
  const entries = [
    makeEntry({ runtimeId: OTHER_RUNTIME_ID, kind: "gemini-cli", name: "Gemini CLI", lifecycle: "not_installed", executablePath: undefined }),
    makeEntry(),
  ];

  it("distinguishes loading, empty and error", () => {
    expect(body({ phase: "loading", data: null, error: null })).toContain(LOADING_TEXT);
    const empty = body({ phase: "ready", data: [], error: null });
    expect(empty).toContain(EMPTY_TEXT);
    expect(empty).not.toContain("runtime-list");
    const failed = body({
      phase: "error",
      data: null,
      error: { kind: "network", message: MESSAGES.network, retryable: true },
    });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(MESSAGES.network);
    expect(failed).toContain("Thử tải lại");
  });

  it("explains the missing session instead of a vague error and offers no retry", () => {
    const out = body({
      phase: "error",
      data: null,
      error: { kind: "session_required", message: MESSAGES.session_required, retryable: false },
    });
    expect(out).toContain(MISSING_SESSION_TEXT.slice(0, 40));
    expect(out).not.toContain("Thử tải lại");
  });

  it("lists runtimes in kind order, keeps stale data with a warning after a failed refresh", () => {
    const out = body({
      phase: "error",
      data: entries,
      error: { kind: "network", message: MESSAGES.network, retryable: true },
    });
    expect(out).toContain(STALE_ERROR_TEXT);
    expect(out.indexOf("Claude Code")).toBeLessThan(out.indexOf("Gemini CLI"));
  });

  it("disables probe buttons only while a list-changing command runs and marks the probing one", () => {
    const probing = body({ phase: "ready", data: entries, error: null }, [probeKey(RUNTIME_ID)]);
    expect(count(probing, 'aria-disabled="true"')).toBe(2);
    expect(probing).toContain("Đang kiểm tra…");
    const discovering = body({ phase: "ready", data: entries, error: null }, ["discover"]);
    expect(count(discovering, 'aria-disabled="true"')).toBe(3);
  });

  it("locks only the runtime that is being verified, and shows the result on that card only", () => {
    const verifying = body({ phase: "ready", data: entries, error: null }, [verifyKey(RUNTIME_ID)]);
    expect(verifying).toContain("Đang kiểm chứng…");
    expect(count(verifying, 'aria-disabled="true"')).toBe(2);
    const withResult = html(
      <RuntimeListBody
        state={{ phase: "ready", data: entries, error: null }}
        busy={new Set()}
        announcement={{ tone: "ok", text: "KẾT QUẢ KIỂM CHỨNG", key: verifyKey(RUNTIME_ID) }}
        onProbe={noop}
        onVerify={noop}
        onRetry={noop}
      />,
    );
    expect(count(withResult, "KẾT QUẢ KIỂM CHỨNG")).toBe(1);
  });
});

describe("RegisterForm", () => {
  const form = (overrides: Partial<Parameters<typeof RegisterForm>[0]> = {}) =>
    html(
      <RegisterForm
        values={EMPTY_REGISTER}
        pathError={undefined}
        busy={false}
        blocked={false}
        onChange={noop}
        onSubmit={noop}
        {...overrides}
      />,
    );

  it("has labelled kind and path inputs with a hint, and every kind option", () => {
    const out = form();
    expect(out).toMatch(/<label for="runtime-register-kind"[^>]*>Loại runtime<\/label>/);
    expect(out).toMatch(/<label for="runtime-register-path"[^>]*>Đường dẫn tuyệt đối tới tệp thực thi<\/label>/);
    expect(out).toContain('aria-describedby="runtime-register-path-hint"');
    expect(KIND_OPTIONS.map((option) => option.label)).toEqual(["Claude Code", "Gemini CLI", "Antigravity CLI"]);
    expect(out).toContain(">Claude Code<");
    expect(out).not.toContain("aria-invalid");
    expect(out).toContain("Đăng ký runtime");
  });

  it("wires the field error to the input with aria-invalid and aria-describedby", () => {
    const out = form({ pathError: "Đường dẫn phải là đường dẫn tuyệt đối." });
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('aria-describedby="runtime-register-path-hint runtime-register-path-error"');
    expect(out).toContain('id="runtime-register-path-error"');
    expect(out).toContain("Đường dẫn phải là đường dẫn tuyệt đối.");
  });

  it("shows a busy label and aria-disabled while registering", () => {
    const out = form({ busy: true });
    expect(out).toContain("Đang đăng ký…");
    expect(out).toContain('aria-disabled="true"');
  });
});

describe("VerifyDialogBody", () => {
  it("states the cost in words and offers an unticked, labelled acknowledgement", () => {
    const out = html(<VerifyDialogBody acknowledged={false} onAcknowledge={noop} />);
    expect(out).toContain(VERIFY_COST_WARNING);
    expect(out).toContain("tối đa 0,05 USD");
    expect(out).toContain("không ảnh hưởng dự án nào");
    expect(out).toContain(VERIFY_ACK_LABEL);
    expect(out).toContain('type="checkbox"');
    expect(out).not.toContain("checked");
  });

  it("shows the acknowledgement as ticked once the user ticks it", () => {
    expect(html(<VerifyDialogBody acknowledged onAcknowledge={noop} />)).toContain("checked");
  });
});

describe("Runtime route", () => {
  const page = html(
    <StaticRouter location="/runtimes">
      <AppRoutes />
    </StaticRouter>,
  );

  it("is a real page with one h1, the cannot-start warning and the real-session note", () => {
    expect(page.split("<h1").length - 1).toBe(1);
    expect(page).toContain(">Runtime</h1>");
    expect(page).toContain(CAPABILITY_BLOCKS_START_TEXT);
    expect(page).toContain(REAL_SESSION_VERIFY_NOTE);
    expect(page).not.toContain("Chưa triển khai");
  });

  it("has labelled sections, always-present live regions and the three actions", () => {
    expect(count(page, "<section aria-labelledby=")).toBe(3);
    for (const heading of ["Thao tác", "Danh sách runtime", "Đăng ký thủ công"]) expect(page).toContain(`>${heading}</h2>`);
    expect(page).toContain('role="status" aria-live="polite"');
    expect(page).toContain('role="alert"');
    expect(page).toContain("Tìm runtime");
    expect(page).toContain("Làm mới");
    expect(page).toContain("Đăng ký thủ công");
    expect(page).toContain(LOADING_TEXT);
  });

  it("is in the navigation and injects no style element", () => {
    expect(page).toContain('href="/runtimes"');
    expect(page).toMatch(/href="\/runtimes"[^>]*>(?:<[^>]+>)*Runtime/);
    expect(page).not.toContain("<style");
  });
});
