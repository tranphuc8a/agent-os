import { theme as antdTheme } from "antd";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "../../../src/client/api/client.js";
import { readCspNonce } from "../../../src/client/ui/cspNonce.js";
import { EmptyState } from "../../../src/client/ui/EmptyState.js";
import { ErrorState } from "../../../src/client/ui/ErrorState.js";
import { LoadingBlock } from "../../../src/client/ui/LoadingBlock.js";
import { PageHeader } from "../../../src/client/ui/PageHeader.js";
import { ResponsiveTable } from "../../../src/client/ui/ResponsiveTable.js";
import { StatusTag } from "../../../src/client/ui/StatusTag.js";
import { installStyleNonce } from "../../../src/client/ui/styleNonce.js";
import { buildTheme } from "../../../src/client/ui/theme.js";

const html = (node: Parameters<typeof renderToString>[0]) => renderToString(node).replaceAll("<!-- -->", "");

function metaWith(content: string | null) {
  return {
    querySelector: (selector: string) =>
      selector === 'meta[name="csp-nonce"]' && content !== null ? { getAttribute: () => content } : null,
  };
}

describe("readCspNonce", () => {
  it("returns the nonce the server rendered", () => {
    expect(readCspNonce(metaWith("abc_DEF-123"))).toBe("abc_DEF-123");
  });

  it.each([null, "", "  ", "__CSP_NONCE__"])("ignores a missing or unreplaced nonce (%s)", (value) => {
    expect(readCspNonce(metaWith(value))).toBeUndefined();
  });
});

describe("StatusTag", () => {
  it("always renders the translated label as text, with the optional prefix", () => {
    const out = html(<StatusTag live prefix="Backend" label="Mất kết nối" tone="error" />);
    expect(out).toContain("Backend: Mất kết nối");
    expect(out).toContain('role="status"');
    expect(out).toContain("ui-status-tag--error");
  });

  it("is not a live region unless asked", () => {
    expect(html(<StatusTag label="Chưa triển khai" tone="neutral" />)).not.toContain('role="status"');
  });
});

describe("ErrorState", () => {
  it("shows the fixed message of the error kind and a retry button only when retry is possible", () => {
    const withRetry = html(<ErrorState kind="network" onRetry={() => undefined} />);
    expect(withRetry).toContain(MESSAGES.network);
    expect(withRetry).toContain("Thử lại");
    expect(withRetry).toContain('role="alert"');
    expect(html(<ErrorState kind="server" />)).not.toContain("Thử lại");
  });

  it("only echoes the opaque correlation id", () => {
    expect(html(<ErrorState kind="api_error" correlationId="c-42" />)).toContain("mã tham chiếu: c-42");
  });
});

describe("PageHeader / EmptyState / LoadingBlock", () => {
  it("renders exactly one h1 and an actions area only when given", () => {
    const withActions = html(<PageHeader title="Tổng quan" description="Mô tả" actions={<button type="button">Làm mới</button>} />);
    expect(withActions.split("<h1").length - 1).toBe(1);
    expect(withActions).toContain("ui-page-header__actions");
    expect(html(<PageHeader title="X" />)).not.toContain("ui-page-header__actions");
  });

  it("explains an empty area in words", () => {
    expect(html(<EmptyState description="Chưa có dữ liệu" />)).toContain("Chưa có dữ liệu");
  });

  it("announces loading without claiming completion", () => {
    const out = html(<LoadingBlock label="Đang tải dự án…" />);
    expect(out).toContain("Đang tải dự án…");
    expect(out).toContain('aria-busy="true"');
  });
});

describe("ResponsiveTable", () => {
  it("renders a labelled group (table layout is lazy; cards below md are covered in the browser check)", () => {
    const out = html(
      <ResponsiveTable
        label="Danh sách thử"
        rows={[{ id: 1 }]}
        rowKey={(row) => row.id}
        columns={[{ title: "Mã", dataIndex: "id" }]}
        renderCard={(row) => <span>{row.id}</span>}
      />,
    );
    expect(out).toContain('aria-label="Danh sách thử"');
  });
});

describe("theme", () => {
  it("keeps one base size and switches algorithm with the colour scheme", () => {
    const light = buildTheme(false);
    const dark = buildTheme(true);
    expect(light.token?.fontSize).toBe(14);
    expect(light.algorithm).toBe(antdTheme.defaultAlgorithm);
    expect(dark.algorithm).toBe(antdTheme.darkAlgorithm);
    expect(light.cssVar).toBeTruthy();
  });
});

describe("installStyleNonce", () => {
  function fakeHost() {
    return { createElement: (tag: string) => ({ tagName: tag, nonce: "" }) } as unknown as Document;
  }

  it("gives only <style> elements the nonce, and patches a host once", () => {
    const host = fakeHost();
    installStyleNonce("n0nce", host);
    installStyleNonce("other", host);
    expect(host.createElement("style").nonce).toBe("n0nce");
    expect(host.createElement("STYLE").nonce).toBe("n0nce");
    expect(host.createElement("div").nonce).toBe("");
  });
});
