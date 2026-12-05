import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { PAGES } from "../../../src/client/app/navigation.js";

function render(url: string): string {
  return renderToString(
    <StaticRouter location={url}>
      <AppRoutes />
    </StaticRouter>,
  );
}

const BADGE = "Chưa triển khai";

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("app shell render", () => {
  it("renders a labelled nav landmark with a link per section and one main", () => {
    const html = render("/");
    expect(html).toContain('<nav class="shell__nav" aria-label="Điều hướng chính"');
    for (const page of PAGES) {
      expect(html).toContain(`href="${page.path}"`);
      expect(html).toContain(`>${page.label}</a>`);
    }
    expect(count(html, "<main")).toBe(1);
    expect(html).toContain('href="#main-content"');
    expect(count(html, "<h1")).toBe(1);
  });

  it("marks only the current section with aria-current", () => {
    const html = render("/tasks");
    expect(count(html, 'aria-current="page"')).toBe(1);
    expect(html).toMatch(/aria-current="page"[^>]*href="\/tasks"|href="\/tasks"[^>]*aria-current="page"/);
  });

  it("shows the checking status in header and overview before any poll finishes", () => {
    const html = render("/").replaceAll("<!-- -->", "");
    expect(count(html, "Backend: Đang kiểm tra")).toBe(2);
    expect(html).toContain("Trạng thái dự án");
    expect(html).toContain("Phase 0");
  });

  it("renders the diagnostics card with the ping buttons and no inline styles", () => {
    const html = render("/");
    expect(html).toContain("Chẩn đoán");
    expect(html).toContain("Gửi ping");
    expect(html).toContain("Gửi lại cùng mã lệnh");
    expect(html).not.toMatch(/\sstyle=/);
    // The replay button is disabled until a first command id exists.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Gửi lại cùng mã lệnh/);
  });

  it("lists every placeholder page with the not-implemented badge on the overview", () => {
    const html = render("/");
    const placeholders = PAGES.filter((page) => page.placeholder);
    expect(count(html, BADGE)).toBe(placeholders.length);
  });

  it.each(PAGES.filter((page) => page.placeholder))(
    "renders $label as an honest placeholder",
    (page) => {
      const html = render(page.path);
      expect(html).toContain(BADGE);
      expect(html).toContain(page.moduleId);
      expect(html).toContain(page.description);
      expect(html).toContain(page.sourcePriority);
    },
  );

  it("flags Skills/Tools as outside the MVP", () => {
    expect(render("/skills-tools")).toContain("ngoài MVP");
  });

  it("renders NotFound for unknown paths without claiming a feature", () => {
    const html = render("/does-not-exist");
    expect(html).toContain("Không tìm thấy trang");
    expect(html).not.toContain(BADGE);
  });

  it("never renders inline style attributes (CSP)", () => {
    for (const page of PAGES) expect(render(page.path)).not.toContain(" style=");
  });
});
