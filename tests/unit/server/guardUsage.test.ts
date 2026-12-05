import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Architecture rule (review C2/L6). The raw MOD-03 guard only PEEKS: it audits nothing and can report an
 * approved decision any number of times. A module that acts on the workspace must therefore go through MOD-09
 * `enforce` (audited decision, single-use approval). Only the files below may touch the raw guard; adding a file
 * here is an explicit, reviewed decision, and a future executor (MOD-07, tools) must not be added.
 */
const ALLOWED = new Map<string, string>([
  ["src/server/application/projects/workspaceGuard.ts", "defines the guard"],
  ["src/server/application/permissions/authorization.ts", "MOD-09 wraps the guard in request / enforce"],
]);

const SRC = path.resolve(__dirname, "../../../src/server");
const ROOT = path.resolve(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const RAW_GUARD = /\b(checkWorkspaceAccess|createWorkspaceGuard)\b/;

/** Code only: the principle is documented in comments, which are not usage. */
const codeOf = (file: string): string =>
  fs
    .readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("raw workspace guard usage", () => {
  const files = sourceFiles(SRC);

  it("the scan sees the whole server source tree", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((file) => file.endsWith(path.join("permissions", "authorization.ts")))).toBe(true);
  });

  it("only the explicitly listed modules reference checkWorkspaceAccess or createWorkspaceGuard", () => {
    const users = files
      .filter((file) => RAW_GUARD.test(codeOf(file)))
      .map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
      .sort();
    expect(users).toEqual([...ALLOWED.keys()].sort());
  });

  it("session commands authorize through MOD-09 enforce", () => {
    const source = codeOf(path.join(SRC, "application/sessions/sessionCommands.ts"));
    expect(source).toMatch(/authorization\.enforce\(/);
    expect(source).not.toMatch(RAW_GUARD);
  });
});
