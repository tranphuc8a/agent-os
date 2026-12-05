import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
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

const RAW_GUARD_NAMES = new Set(["checkWorkspaceAccess", "createWorkspaceGuard"]);

/** The value of an expression made only of string literals, `+` and template spans of such; undefined when anything is dynamic. */
function staticString(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return staticString(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticString(node.left);
    const right = staticString(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      const inner = staticString(span.expression);
      if (inner === undefined) return undefined;
      text += inner + span.literal.text;
    }
    return text;
  }
  return undefined;
}

/**
 * Whether the source names the raw guard in code: as an identifier (call, property, import, destructuring), as a
 * statically known element key (`guard["check" + "WorkspaceAccess"]`), or through a computed key on something
 * called guard that cannot be read statically. Comments and unrelated string contents are not code, so they do not
 * count; the check works on the syntax tree, not on text.
 */
function usesRawGuard(source: string): boolean {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && RAW_GUARD_NAMES.has(node.text)) {
      found = true;
      return;
    }
    if (ts.isElementAccessExpression(node)) {
      const key = staticString(node.argumentExpression);
      if (key !== undefined ? RAW_GUARD_NAMES.has(key) : /guard/i.test(node.expression.getText(file))) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const codeOf = (file: string): string => fs.readFileSync(file, "utf8");

describe("usesRawGuard", () => {
  const samples: Record<string, string> = {
    "plain call": "guard.checkWorkspaceAccess(x);",
    "a string with // before the call on the same line": 'const u = "a//b"; guard.checkWorkspaceAccess(x);',
    "a string containing /* that would hide everything up to the next */": 'const g = "/*"; guard.checkWorkspaceAccess(x); const h = "*/";',
    "bracket access built from literals": 'guard["check" + "WorkspaceAccess"](x);',
    "bracket access with a plain literal": 'guard["checkWorkspaceAccess"](x);',
    "bracket access with a template literal": "guard[`check${'Workspace'}Access`](x);",
    "a computed key on a guard": "guard[name](x);",
    "an import": 'import { createWorkspaceGuard } from "./workspaceGuard.js";',
    "a destructuring": "const { checkWorkspaceAccess } = guard;",
  };
  for (const [name, source] of Object.entries(samples)) {
    it(`finds it in: ${name}`, () => {
      expect(usesRawGuard(source)).toBe(true);
    });
  }

  it("ignores the names in comments and in strings that are not used as a key", () => {
    expect(usesRawGuard("// guard.checkWorkspaceAccess(x)\n/* createWorkspaceGuard */ const a = 1;")).toBe(false);
    expect(usesRawGuard('const message = "call checkWorkspaceAccess"; items["other"] = 1;')).toBe(false);
  });
});

describe("raw workspace guard usage", () => {
  const files = sourceFiles(SRC);

  it("the scan sees the whole server source tree", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((file) => file.endsWith(path.join("permissions", "authorization.ts")))).toBe(true);
  });

  it("only the explicitly listed modules reference checkWorkspaceAccess or createWorkspaceGuard", () => {
    const users = files
      .filter((file) => usesRawGuard(codeOf(file)))
      .map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
      .sort();
    expect(users).toEqual([...ALLOWED.keys()].sort());
  });

  it("session commands authorize through MOD-09 enforce", () => {
    const source = codeOf(path.join(SRC, "application/sessions/sessionCommands.ts"));
    expect(source).toMatch(/authorization\.enforce\(/);
    expect(usesRawGuard(source)).toBe(false);
  });
});
