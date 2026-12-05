import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { MESSAGES } from "../../../src/client/api/client.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import { CapabilityPanel } from "../../../src/client/features/runtime/CapabilityPanel.js";
import { RegisterForm } from "../../../src/client/features/runtime/RegisterForm.js";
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
import type { LoadState } from "../../../src/client/features/projects/loadState.js";
import type { RuntimeEntry } from "../../../src/client/features/runtime/runtimeApi.js";
import { makeEntry, makeReport, OTHER_RUNTIME_ID, RUNTIME_ID } from "./runtimeTestKit.js";

const html = (node: React.ReactElement): string => renderToString(node).replaceAll("<!-- -->", "");
const noop = (): void => undefined;

function card(entry: RuntimeEntry, overrides: { probing?: boolean; blocked?: boolean } = {}): string {
  return html(
    <RuntimeCard
      runtime={entry.runtime}
      capabilities={entry.capabilities}
      probing={overrides.probing ?? false}
      blocked={overrides.blocked ?? false}
      onProbe={noop}
    />,
  );
}

describe("RuntimeCard", () => {
  it("shows kind, text lifecycle label, version, selectable path, last check and a probe button", () => {
    const out = card(makeEntry({ lifecycle: "discovered" }));
    expect(out).toContain("<h3");
    expect(out).toContain("Claude Code");
    expect(out).toContain("Đã phát hiện");
    expect(out).toContain("2.1.332");
    expect(out).toContain('<code class="runtime-path">/opt/tools/claude</code>');
    expect(out).toContain('<time dateTime="2026-12-05T08:00:00.000Z"');
    expect(out).toContain("Tự phát hiện");
    expect(out).toContain('aria-label="Kiểm tra Claude Code (mã 6b8f2c1e)"');
    expect(out).toContain("Chưa được kiểm tra");
    expect(out).toContain("Bằng chứng trạng thái (1)");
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
    expect(probing).toContain('aria-disabled="true"');
    expect(probing).toContain("Đang kiểm tra…");
    expect(probing).toContain('aria-label="Đang kiểm tra Claude Code (mã 6b8f2c1e)"');
    expect(card(makeEntry(), { blocked: true })).toContain('aria-disabled="true"');
    expect(card(makeEntry())).toContain('aria-disabled="false"');
  });
});

describe("CapabilityPanel", () => {
  it("labels start/output/stop in words and warns that unverified means no session start", () => {
    const entry = makeEntry();
    const out = html(<CapabilityPanel runtimeId={RUNTIME_ID} load={entry.capabilities} />);
    expect(out).toContain("Bắt đầu phiên (start)");
    expect(out).toContain("Đọc đầu ra (output)");
    expect(out).toContain("Dừng phiên (stop)");
    expect(out.split("Chưa xác minh</span>").length - 1).toBe(3);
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
    expect(mixed).toContain("Chưa xác minh</span>");
    expect(mixed).toContain(CAPABILITY_BLOCKS_START_TEXT);
    const all = html(
      <CapabilityPanel
        runtimeId={RUNTIME_ID}
        load={makeEntry({}, makeReport({ start: "supported", output: "supported", stop: "supported" })).capabilities}
      />,
    );
    expect(all).not.toContain(CAPABILITY_BLOCKS_START_TEXT);
    expect(all.split("Đã xác minh hỗ trợ").length - 1).toBe(3);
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
    expect(out.split("Chưa xác minh</span>").length - 1).toBe(3);
  });
});

describe("RuntimeListBody", () => {
  const body = (state: LoadState<RuntimeEntry[]>, busy: string[] = []) =>
    html(<RuntimeListBody state={state} busy={new Set(busy)} onProbe={noop} onRetry={noop} />);
  const entries = [
    makeEntry({ runtimeId: OTHER_RUNTIME_ID, kind: "gemini-cli", name: "Gemini CLI", lifecycle: "not_installed", executablePath: undefined }),
    makeEntry(),
  ];

  it("distinguishes loading, empty and error", () => {
    expect(body({ phase: "loading", data: null, error: null })).toContain(LOADING_TEXT);
    const empty = body({ phase: "ready", data: [], error: null });
    expect(empty).toContain(EMPTY_TEXT);
    expect(empty).not.toContain("<ul");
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
    expect(probing.split('aria-disabled="true"').length - 1).toBe(1);
    expect(probing).toContain("Đang kiểm tra…");
    const discovering = body({ phase: "ready", data: entries, error: null }, ["discover"]);
    expect(discovering.split('aria-disabled="true"').length - 1).toBe(2);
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
    expect(out).toContain('<label for="runtime-register-kind">Loại runtime</label>');
    expect(out).toContain('<label for="runtime-register-path">Đường dẫn tuyệt đối tới tệp thực thi</label>');
    expect(out).toContain('aria-describedby="runtime-register-path-hint"');
    for (const label of ["Claude Code", "Gemini CLI", "Antigravity CLI"]) expect(out).toContain(`>${label}</option>`);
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
    expect(page).toContain('aria-labelledby="runtime-actions-heading"');
    expect(page).toContain('aria-labelledby="runtime-list-heading"');
    expect(page).toContain('aria-labelledby="runtime-register-heading"');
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
