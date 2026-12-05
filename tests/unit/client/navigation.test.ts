import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  documentTitleFor,
  findPageByPath,
  PAGES,
} from "../../../src/client/app/navigation.js";

const REQUIRED_PATHS = [
  "/",
  "/projects",
  "/tasks",
  "/agents",
  "/runtimes",
  "/sessions",
  "/runs",
  "/skills-tools",
  "/usage",
  "/settings",
];

function readModuleIndex(): Map<string, string> {
  const readme = readFileSync(
    fileURLToPath(new URL("../../../docs/modules/README.md", import.meta.url)),
    "utf8",
  );
  const rows = new Map<string, string>();
  for (const line of readme.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const id = cells[1];
    const priority = cells[3];
    if (id !== undefined && priority !== undefined && /^MOD-\d{2}$/.test(id)) {
      rows.set(id, priority);
    }
  }
  return rows;
}

describe("navigation table", () => {
  it("has the nine UI-001 sections plus Runtime (MOD-01) at the required paths, in order", () => {
    expect(PAGES.map((page) => page.path)).toEqual(REQUIRED_PATHS);
  });

  it("has unique ids, paths and labels", () => {
    for (const key of ["id", "path", "label"] as const) {
      const values = PAGES.map((page) => page[key]);
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it("keeps module and priority identical to docs/modules/README.md", () => {
    const index = readModuleIndex();
    expect(index.size).toBe(16);
    for (const page of PAGES) {
      expect(index.get(page.moduleId), page.id).toBe(page.sourcePriority);
      expect(page.sourcePriority.startsWith(page.priority), page.id).toBe(true);
    }
  });

  it("marks only Skills/Tools as outside MVP", () => {
    expect(PAGES.filter((page) => page.outsideMvp).map((page) => page.id)).toEqual([
      "skills-tools",
    ]);
  });

  it("only the implemented pages are not placeholders", () => {
    expect(PAGES.filter((page) => !page.placeholder).map((page) => page.id)).toEqual([
      "overview",
      "projects",
      "tasks",
      "agents",
      "runtimes",
      "sessions",
    ]);
  });

  it("gives every page a non-empty description", () => {
    for (const page of PAGES) expect(page.description.length).toBeGreaterThan(10);
  });

  it("finds pages by path, tolerating a trailing slash", () => {
    expect(findPageByPath("/usage")?.id).toBe("usage");
    expect(findPageByPath("/usage/")?.id).toBe("usage");
    expect(findPageByPath("/")?.id).toBe("overview");
    expect(findPageByPath("/nope")).toBeUndefined();
  });

  it("builds document titles", () => {
    expect(documentTitleFor(findPageByPath("/tasks"))).toBe("Tasks — Agent OS");
    expect(documentTitleFor(undefined)).toContain("Không tìm thấy");
  });
});
