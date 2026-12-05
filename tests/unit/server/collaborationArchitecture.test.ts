import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Architecture rules of MOD-06 (CE-007, design §2/§6, ADR 0014): a message is data. The module stores it and reports
 * transport evidence; it never changes task/session/run state, never grants permission and never executes anything.
 *
 * Every rule works on the TypeScript syntax tree, not on text, so a rewrite of the same thing (namespace or default
 * import, re-export, dynamic import(), require, process.getBuiltinModule, string concatenation, quoted or
 * differently-cased SQL) is still found. Each checker is proved against a list of such rewrites below.
 */
const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/server");

const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });

const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

const collaborationFiles = [
  ...files(path.join(SRC, "application/collaboration")),
  ...files(path.join(SRC, "domain/collaboration")),
  path.join(SRC, "http/collaboration.ts"),
  path.join(SRC, "infrastructure/sqlite/collaborationRepository.ts"),
];
const REPOSITORY_FILE = path.join(SRC, "infrastructure/sqlite/collaborationRepository.ts");
const OWN_TABLES = new Set(["messages", "handoffs", "message_attempts", "message_transport_events"]);

const parse = (source: string): ts.SourceFile => ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);

/** The value of an expression made only of string literals, `+`, parentheses and template spans of such; undefined when anything is dynamic. */
function staticString(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return staticString(node.expression);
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

/** Every piece of text the code contains, with dynamic parts of a template or concatenation replaced by `?`. */
function textsOf(file: ts.SourceFile): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    const whole = staticString(node);
    if (whole !== undefined) {
      texts.push(whole);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      texts.push([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("?"));
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const parts: string[] = [];
      const flatten = (part: ts.Expression): void => {
        if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.PlusToken) {
          flatten(part.left);
          flatten(part.right);
        } else parts.push(staticString(part) ?? "?");
      };
      flatten(node);
      texts.push(parts.join(""));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return texts;
}

type Module = { specifier: string | undefined; kind: "import" | "export" | "dynamic" | "require" | "builtin"; names: string[] | "all" };

const nameOf = (specifier: ts.ImportSpecifier | ts.ExportSpecifier): string => (specifier.propertyName ?? specifier.name).text;

/**
 * Every module the source reaches: static import (named, default, namespace, side-effect), `import x = require()`,
 * export-from, `import()`, `require()` and `process.getBuiltinModule()`. `names` is "all" when the whole module is
 * taken (default, namespace, export *, dynamic) and the specifier undefined when it is not a literal.
 */
function modulesOf(source: string): Module[] {
  const file = parse(source);
  const found: Module[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const names: string[] | "all" =
        clause === undefined
          ? []
          : clause.name !== undefined || (clause.namedBindings !== undefined && ts.isNamespaceImport(clause.namedBindings))
            ? "all"
            : clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)
              ? clause.namedBindings.elements.map(nameOf)
              : [];
      found.push({ specifier: staticString(node.moduleSpecifier), kind: "import", names });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      const names: string[] | "all" =
        node.exportClause !== undefined && ts.isNamedExports(node.exportClause) ? node.exportClause.elements.map(nameOf) : "all";
      found.push({ specifier: staticString(node.moduleSpecifier), kind: "export", names });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      found.push({ specifier: staticString(node.moduleReference.expression), kind: "require", names: "all" });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const argument = node.arguments[0];
      const specifier = argument === undefined ? undefined : staticString(argument);
      if (callee.kind === ts.SyntaxKind.ImportKeyword) found.push({ specifier, kind: "dynamic", names: "all" });
      else if (ts.isIdentifier(callee) && callee.text === "require") found.push({ specifier, kind: "require", names: "all" });
      else if (
        (ts.isPropertyAccessExpression(callee) && callee.name.text === "getBuiltinModule") ||
        (ts.isElementAccessExpression(callee) && staticString(callee.argumentExpression) === "getBuiltinModule")
      ) {
        found.push({ specifier, kind: "builtin", names: "all" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const FORBIDDEN_MODULE = /^(node:)?(child_process|fs|fs\/promises|net|http|https|http2|tls|dgram|cluster|worker_threads|vm|dns|readline|repl|inspector|module)$/;
const USE_CASE_MODULE = /application\/(tasks|sessions|agents|projects|runtime|permissions)\//;
const OTHER_MODULE_FILE = /\/(tasks|sessions|agents|projects|runtime|permissions)\/[A-Za-z]+\.js$/;
const FORBIDDEN_INFRASTRUCTURE = /infrastructure\/(process|filesystem|runtime-adapters)/;
const READ_ONLY_REPOSITORIES = new Map<string, readonly string[]>([
  ["taskRepository", ["findTask"]],
  ["sessionRepository", ["findSession"]],
  ["agentRepository", ["findAgent"]],
]);

/** Violations of the "message is data" import rules in one source text. */
function importViolations(source: string): string[] {
  const violations: string[] = [];
  for (const module of modulesOf(source)) {
    const { specifier } = module;
    if (specifier === undefined) {
      violations.push(`${module.kind} of a module that cannot be read statically`);
      continue;
    }
    if (FORBIDDEN_MODULE.test(specifier)) violations.push(`${module.kind} of ${specifier}`);
    if (USE_CASE_MODULE.test(specifier) || OTHER_MODULE_FILE.test(specifier)) violations.push(`${module.kind} of ${specifier}`);
    if (FORBIDDEN_INFRASTRUCTURE.test(specifier)) violations.push(`${module.kind} of ${specifier}`);
    const repository = [...READ_ONLY_REPOSITORIES.keys()].find((name) => specifier.endsWith(`/${name}.js`) || specifier.endsWith(`/${name}`));
    if (repository !== undefined) {
      const allowed = READ_ONLY_REPOSITORIES.get(repository) ?? [];
      if (module.names === "all") violations.push(`${module.kind} of all of ${repository}`);
      else for (const name of module.names) if (!allowed.includes(name)) violations.push(`${module.kind} of ${repository}.${name}`);
    }
  }
  return violations;
}

const FORBIDDEN_IDENTIFIERS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "authorization",
  "approvalGate",
  "workspaceGuard",
  "checkWorkspaceAccess",
  "createWorkspaceGuard",
  "enforce",
]);
const SQL_CALLS = new Set(["prepare", "exec", "pragma", "loadExtension", "backup"]);

/** Names the code uses (identifiers, property names, and element-access keys it can read) that must not appear in MOD-06. */
function identifierViolations(source: string): string[] {
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && FORBIDDEN_IDENTIFIERS.has(node.text)) violations.push(node.text);
    if (ts.isElementAccessExpression(node)) {
      const key = staticString(node.argumentExpression);
      if (key !== undefined && FORBIDDEN_IDENTIFIERS.has(key)) violations.push(key);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return violations;
}

/** Calls that run SQL (`.prepare`, `.exec`, `.pragma`, ...), by property or statically known element key. */
function sqlCalls(file: ts.SourceFile): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isElementAccessExpression(callee)
          ? (staticString(callee.argumentExpression) ?? "?")
          : undefined;
      if (name !== undefined && (SQL_CALLS.has(name) || name === "?")) calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return calls;
}

const normalizeSql = (text: string): string => text.replace(/["`[\]]/g, "").replace(/\s+/g, " ").trim();
const WRITE =
  /\b(?:(INSERT(?: OR \w+)? INTO) ([\w?]+)(?= ?(?:\(|VALUES\b|SELECT\b|DEFAULT\b|$))|(REPLACE INTO) ([\w?]+)(?= ?(?:\(|VALUES\b|SELECT\b|DEFAULT\b|$))|(UPDATE(?: OR \w+)?) ([\w?]+)(?= SET\b)|(DELETE FROM) ([\w?]+)(?= ?(?:WHERE\b|RETURNING\b|;|$)))/gi;

/** The tables a piece of SQL text writes to, with the statement kind. Quotes, line breaks and case do not hide them. */
function writesIn(text: string): { kind: string; table: string }[] {
  const writes: { kind: string; table: string }[] = [];
  for (const match of normalizeSql(text).matchAll(WRITE)) {
    const groups = [match.slice(1, 3), match.slice(3, 5), match.slice(5, 7), match.slice(7, 9)];
    const [kind, table] = groups.find((group) => group[0] !== undefined) ?? [];
    writes.push({ kind: (kind ?? "").toUpperCase().replace(/\s+/g, " "), table: (table ?? "").toLowerCase() });
  }
  return writes;
}

/**
 * SQL rules. A file outside the repository may not run SQL at all. The repository may only INSERT INTO its own four
 * tables (no UPDATE, DELETE, REPLACE, INSERT OR ...), and a statement it builds dynamically must start with SELECT.
 * Text in any file that reads like a write to a table of another module is a violation as well.
 */
function sqlViolations(source: string, isRepository: boolean): string[] {
  const file = parse(source);
  const violations: string[] = [];
  if (!isRepository) for (const call of sqlCalls(file)) violations.push(`SQL call outside the repository: ${call.expression.getText(file)}`);
  for (const text of textsOf(file)) {
    for (const write of writesIn(text)) {
      if (!isRepository) violations.push(`${write.kind} ${write.table}`);
      else if (write.kind !== "INSERT INTO" || !OWN_TABLES.has(write.table)) violations.push(`${write.kind} ${write.table}`);
    }
  }
  if (isRepository) {
    for (const call of sqlCalls(file)) {
      const callee = call.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isElementAccessExpression(callee) ? staticString(callee.argumentExpression) : undefined;
      if (name !== "prepare") violations.push(`SQL call other than prepare: ${callee.getText(file)}`);
      const argument = call.arguments[0];
      if (argument === undefined) continue;
      const known = staticString(argument);
      const head = known ?? (ts.isTemplateExpression(argument) ? argument.head.text : undefined);
      if (head === undefined || !/^\s*(SELECT|INSERT INTO)\b/i.test(head)) violations.push("SQL the scan cannot read or that is not a SELECT/INSERT");
    }
  }
  return violations;
}

const AGENT_PATH = /^(recordFromAgent|recordHandoffFromAgent)$/;

/** Whether the source names something in `pattern` as identifier, string, or property (comments do not count). */
function namesAny(source: string, pattern: RegExp): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && pattern.test(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return found;
}

/** Registered HTTP methods of `app.<method>(...)` and `app["<method>"](...)`, and `app.route`/`app.all` which can register any. */
function routeMethods(source: string): string[] {
  const methods: string[] = [];
  const file = parse(source);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.getText(file) === "app") methods.push(callee.name.text);
      else if (ts.isElementAccessExpression(callee) && callee.expression.getText(file) === "app") methods.push(staticString(callee.argumentExpression) ?? "?");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return methods;
}

/** Property names an input schema declares, following the shapes it spreads (`...contextShape`). */
function inputFieldNames(source: string, schemas: readonly string[]): string[] {
  const file = parse(source);
  const declarations = new Map<string, ts.Expression>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) declarations.set(declaration.name.text, declaration.initializer);
    }
  }
  const names: string[] = [];
  const seen = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = node.name;
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) names.push(name.text);
    }
    if (ts.isSpreadAssignment(node) && ts.isIdentifier(node.expression)) follow(node.expression.text);
    if (ts.isIdentifier(node) && declarations.has(node.text) && /Shape$/.test(node.text)) follow(node.text);
    ts.forEachChild(node, collect);
  };
  const follow = (name: string): void => {
    const initializer = declarations.get(name);
    if (initializer === undefined || seen.has(name)) return;
    seen.add(name);
    collect(initializer);
  };
  for (const schema of schemas) follow(schema);
  return names;
}

const read = (file: string): string => fs.readFileSync(file, "utf8");

describe("the checkers find every rewrite of what they forbid", () => {
  const importSamples: Record<string, string> = {
    "named import of a write function": 'import { updateTask } from "../../infrastructure/sqlite/taskRepository.js";',
    "default import of a repository": 'import repo from "../../infrastructure/sqlite/taskRepository.js";',
    "namespace import of a repository": 'import * as tasks from "../../infrastructure/sqlite/sessionRepository.js";',
    "re-export of a repository": 'export * from "../../infrastructure/sqlite/agentRepository.js";',
    "named re-export of a write function": 'export { insertSession } from "../../infrastructure/sqlite/sessionRepository.js";',
    "dynamic import of a repository": 'const m = await import("../../infrastructure/sqlite/taskRepository.js");',
    "import of a task use case": 'import { createTask } from "../tasks/taskService.js";',
    "import of node:fs": 'import { readFileSync } from "node:fs";',
    "import of fs without the prefix": 'import fs from "fs";',
    "import of fs/promises": 'import { readFile } from "node:fs/promises";',
    "namespace import of child_process": 'import * as cp from "node:child_process";',
    "re-export of child_process": 'export { spawn as run } from "child_process";',
    "dynamic import of node:net": 'const net = await import("node:net");',
    "dynamic import with a concatenated name": 'const m = await import("node:" + "child_process");',
    "dynamic import with a name that is not a literal": "const m = await import(name);",
    "require": 'const fs = require("fs");',
    "import equals require": 'import cp = require("child_process");',
    "process.getBuiltinModule": 'const cp = process.getBuiltinModule("node:child_process");',
    "process['getBuiltinModule']": 'const cp = process["getBuiltinModule"]("fs");',
    "process.getBuiltinModule with a computed name": "const cp = process.getBuiltinModule(name);",
    "import of the runtime adapters": 'import { x } from "../../infrastructure/runtime-adapters/claude.js";',
    "import of the process infrastructure": 'import { x } from "../../infrastructure/process/supervisor.js";',
  };
  for (const [name, source] of Object.entries(importSamples)) {
    it(`import rules find: ${name}`, () => {
      expect(importViolations(source).length).toBeGreaterThan(0);
    });
  }

  it("import rules accept the read-only lookups and the module's own files", () => {
    expect(
      importViolations(
        [
          'import { findTask } from "../../infrastructure/sqlite/taskRepository.js";',
          'import { type Db } from "../../infrastructure/sqlite/database.js";',
          'import { findAgent } from "../x/agentRepository.js";',
          'import { findSession } from "../x/sessionRepository.js";',
          'import { randomUUID } from "node:crypto";',
          'export { a } from "./a.js";',
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  const identifierSamples: Record<string, string> = {
    "a call": "spawn(cmd);",
    "a method": "child.execSync(cmd);",
    "an element key": 'cp["exec"](cmd);',
    "a concatenated element key": 'cp["ex" + "ec"](cmd);',
    "a destructuring": "const { execFile } = cp;",
    "the guard": "guard.checkWorkspaceAccess(x);",
    "enforce": "authorization.enforce(x);",
  };
  for (const [name, source] of Object.entries(identifierSamples)) {
    it(`identifier rules find: ${name}`, () => {
      expect(identifierViolations(source).length).toBeGreaterThan(0);
    });
  }

  it("identifier rules ignore comments and unrelated strings", () => {
    expect(identifierViolations('// spawn exec enforce\nconst message = "please enforce the policy";')).toEqual([]);
  });

  const sqlSamples: Record<string, string> = {
    "quoted table": `db.prepare('UPDATE "tasks" SET lifecycle = 1').run();`,
    "backtick-quoted table": "db.prepare('UPDATE `tasks` SET lifecycle = 1').run();",
    "bracket-quoted table": "db.prepare('DELETE FROM [sessions]').run();",
    "line breaks": "db.prepare(`update\n  tasks set lifecycle = 1`).run();",
    "lower case": "db.prepare('delete from approvals').run();",
    "REPLACE INTO": 'db.prepare("REPLACE INTO tasks (task_id) VALUES (1)").run();',
    "INSERT OR REPLACE": 'db.prepare("INSERT OR REPLACE INTO approvals (approval_id) VALUES (1)").run();',
    "INSERT OR IGNORE into another module's table": 'db.prepare("INSERT OR IGNORE INTO events (x) VALUES (1)").run();',
    "plain insert into another module's table": 'db.prepare("INSERT INTO tasks (x) VALUES (1)").run();',
    "string concatenation": 'db.prepare("UPDA" + "TE tasks SET x = 1").run();',
    "concatenation with a dynamic part": 'db.prepare("UPDATE " + table + " SET x = 1").run();',
    "template with a static head": "db.prepare(`UPDATE tasks SET x = ${v}`).run();",
    "exec": 'db.exec("DELETE FROM tasks");',
    "pragma": 'db.pragma("writable_schema = ON");',
    "element-access call": 'db["prepare"]("SELECT 1");',
    "a call whose name is computed": 'db[name]("SELECT 1");',
  };
  for (const [name, source] of Object.entries(sqlSamples)) {
    it(`SQL rules find, outside the repository: ${name}`, () => {
      expect(sqlViolations(source, false).length).toBeGreaterThan(0);
    });
  }

  const repositorySamples: Record<string, string> = {
    "an UPDATE of its own table": 'db.prepare("UPDATE messages SET content = ?").run(x);',
    "a DELETE of its own table": 'db.prepare("DELETE FROM message_transport_events").run();',
    "REPLACE INTO its own table": 'db.prepare("REPLACE INTO messages (a) VALUES (?)").run(x);',
    "INSERT OR REPLACE into its own table": 'db.prepare("INSERT OR REPLACE INTO handoffs (a) VALUES (?)").run(x);',
    "INSERT OR IGNORE into its own table": 'db.prepare("insert or ignore into handoffs (a) values (?)").run(x);',
    "a write to another module's table": 'db.prepare("INSERT INTO tasks (a) VALUES (?)").run(x);',
    "a statement that is neither SELECT nor INSERT": "db.prepare(sql).run();",
    "a dynamic statement that does not start with SELECT": "db.prepare(`${verb} FROM messages`).run();",
    "exec": 'db.exec("SELECT 1");',
  };
  for (const [name, source] of Object.entries(repositorySamples)) {
    it(`SQL rules find, inside the repository: ${name}`, () => {
      expect(sqlViolations(source, true).length).toBeGreaterThan(0);
    });
  }

  it("SQL rules accept the repository's own inserts and selects, and ordinary prose", () => {
    expect(
      sqlViolations(
        [
          'db.prepare("INSERT INTO messages (a) VALUES (?)").run(x);',
          'db.prepare("SELECT * FROM messages WHERE message_id = ?").get(id);',
          "db.prepare(`SELECT * FROM messages ${where} ORDER BY seq`).all();",
          'const note = "Please update the docs";',
        ].join("\n"),
        true,
      ),
    ).toEqual([]);
    expect(sqlViolations(`const note = "update tasks later";`, false)).toEqual([]);
    expect(sqlViolations(`const sql = "update tasks set x = 1";`, false)).toEqual(["UPDATE tasks"]);
  });

  const routeSamples: Record<string, string> = {
    post: "app.post(path, handler);",
    put: "app.put(path, handler);",
    patch: "app.patch(path, handler);",
    delete: "app.delete(path, handler);",
    "an element-access post": 'app["post"](path, handler);',
    "a concatenated element key": 'app["po" + "st"](path, handler);',
    route: "app.route({ method: 'POST', url: path });",
    all: "app.all(path, handler);",
    "a computed key": "app[method](path, handler);",
  };
  for (const [name, source] of Object.entries(routeSamples)) {
    it(`route rules find: ${name}`, () => {
      expect(routeMethods(source).some((method) => method !== "get")).toBe(true);
    });
  }

  it("route rules accept app.get", () => {
    expect(routeMethods('app.get(path, handler);\napp.get<{ Params: { id: string } }>(`${p}/:id`, handler);')).toEqual(["get", "get"]);
  });

  it("the agent path is found as identifier, string, property or element key, and not in comments", () => {
    for (const source of [
      "service.recordFromAgent(x);",
      'service["recordFromAgent"](x);',
      "const { recordHandoffFromAgent } = service;",
      'const name = "recordFromAgent";',
    ]) {
      expect(namesAny(source, AGENT_PATH).length, source).toBeGreaterThan(0);
    }
    expect(namesAny("// recordFromAgent", AGENT_PATH)).toEqual([]);
  });

  it("input fields are found through the shapes a schema spreads, and a forbidden one is reported", () => {
    const source = `
      const contextShape = { taskId: a };
      const browserSenderShape = { origin: b, senderId: c };
      export const createMessageInputSchema = z.strictObject({ kind: k, ...contextShape, ...browserSenderShape });
    `;
    expect(inputFieldNames(source, ["createMessageInputSchema"]).sort()).toEqual(["kind", "origin", "senderId", "taskId"]);
  });
});

describe("MOD-06 source scan", () => {
  it("sees the whole module", () => {
    expect(collaborationFiles.length).toBeGreaterThan(10);
    for (const file of collaborationFiles) expect(fs.existsSync(file), file).toBe(true);
  });

  it("only READS tasks, sessions and agents, reaches no shell, filesystem, process, permission service or use case of another module", () => {
    for (const file of collaborationFiles) expect(importViolations(read(file)), rel(file)).toEqual([]);
  });

  it("names no way to a shell, a process, the permission service or the workspace guard", () => {
    for (const file of collaborationFiles) expect(identifierViolations(read(file)), rel(file)).toEqual([]);
  });

  it("runs SQL only in its repository, which only inserts into its own tables and never updates, deletes or replaces", () => {
    for (const file of collaborationFiles) expect(sqlViolations(read(file), file === REPOSITORY_FILE), rel(file)).toEqual([]);
  });

  it("the HTTP file registers reads only and never reaches the agent path or the evidence recorder", () => {
    const source = read(path.join(SRC, "http/collaboration.ts"));
    const methods = routeMethods(source);
    expect(methods.length).toBeGreaterThan(0);
    expect([...new Set(methods)]).toEqual(["get"]);
    expect(
      namesAny(source, /^(recordFromAgent|recordHandoffFromAgent|recordTransportEvidence|requestDeliveryAttempt|createFromUser|createHandoffFromUser)$/),
    ).toEqual([]);
  });

  it("the browser commands only use the user path of the service", () => {
    const source = read(path.join(SRC, "application/collaboration/collaborationCommands.ts"));
    const used = new Set(namesAny(source, /^(createFromUser|createHandoffFromUser)$/));
    expect([...used].sort()).toEqual(["createFromUser", "createHandoffFromUser"]);
    expect(namesAny(source, /^(recordFromAgent|recordHandoffFromAgent|recordTransportEvidence|senderAgentId)$/)).toEqual([]);
  });

  it("no other file of the server hands out the agent path: only the service defines it", () => {
    const users = files(SRC)
      .filter((file) => namesAny(read(file), AGENT_PATH).length > 0)
      .map(rel)
      .sort();
    expect(users).toEqual(["src/server/application/collaboration/messageService.ts"]);
  });

  it("the shared contract has no field named after a sender kind, origin, or a writable state in the browser inputs", () => {
    const names = inputFieldNames(read(path.join(ROOT, "src/shared/contracts/collaboration.ts")), [
      "createMessageInputSchema",
      "createHandoffInputSchema",
    ]);
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => /^(origin|senderKind|senderRole|transportState|state|evidence|missingFields|evidenceConflict)$/.test(name))).toEqual([]);
  });
});
