import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Shared syntax-tree checkers for the architecture tests of the modules. Every rule works on the TypeScript syntax
 * tree, not on text, so a rewrite of the same thing (namespace or default import, re-export, dynamic import(),
 * require, process.getBuiltinModule, string concatenation, quoted or differently-cased SQL) is still found.
 */
export const ROOT = path.resolve(__dirname, "../..");
export const SRC = path.join(ROOT, "src/server");

export const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });

export const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

export const parse = (source: string): ts.SourceFile => ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);

/** The value of an expression made only of string literals, `+`, parentheses and template spans of such; undefined when anything is dynamic. */
export function staticString(node: ts.Node): string | undefined {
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
  if (ts.isCallExpression(node)) return staticCall(node);
  return undefined;
}

const staticNumber = (node: ts.Node): number | undefined => (ts.isNumericLiteral(node) ? Number(node.text) : undefined);

/** `"a".concat("b")`, `["a", "b"].join("")`, `"A".toLowerCase()`, `String.fromCharCode(99, 100)`: calls whose result is known without running them. */
function staticCall(node: ts.CallExpression): string | undefined {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  const method = callee.name.text;
  const receiver = callee.expression;
  if (ts.isIdentifier(receiver) && receiver.text === "String" && (method === "fromCharCode" || method === "fromCodePoint")) {
    const codes = node.arguments.map(staticNumber);
    if (codes.some((code) => code === undefined || !Number.isInteger(code) || code < 0 || code > 0x10ffff)) return undefined;
    return String.fromCodePoint(...(codes as number[]));
  }
  if (method === "join" && ts.isArrayLiteralExpression(receiver)) {
    const parts = receiver.elements.map(staticString);
    const separator = node.arguments[0] === undefined ? "," : staticString(node.arguments[0]);
    if (separator === undefined || parts.some((part) => part === undefined)) return undefined;
    return (parts as string[]).join(separator);
  }
  const text = staticString(receiver);
  if (text === undefined) return undefined;
  if (method === "toLowerCase" || method === "toUpperCase" || method === "trim") {
    return node.arguments.length === 0 ? (method === "trim" ? text.trim() : method === "toLowerCase" ? text.toLowerCase() : text.toUpperCase()) : undefined;
  }
  if (method === "concat") {
    const rest = node.arguments.map(staticString);
    return rest.some((part) => part === undefined) ? undefined : text + (rest as string[]).join("");
  }
  return undefined;
}

/** Every piece of text the code contains, with dynamic parts of a template or concatenation replaced by `?`. */
export function textsOf(file: ts.SourceFile): string[] {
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

export type Module = {
  specifier: string | undefined;
  kind: "import" | "export" | "dynamic" | "require" | "builtin";
  names: string[] | "all";
  /** `import type ...` / `export type ...` / every named import marked `type`: erased at compile time, it loads nothing. */
  typeOnly: boolean;
};

const nameOf = (specifier: ts.ImportSpecifier | ts.ExportSpecifier): string => (specifier.propertyName ?? specifier.name).text;

/**
 * Every module the source reaches: static import (named, default, namespace, side-effect), `import x = require()`,
 * export-from, `import()`, `require()` and `process.getBuiltinModule()`. `names` is "all" when the whole module is
 * taken (default, namespace, export *, dynamic) and the specifier undefined when it is not a literal.
 */
export function modulesOf(source: string): Module[] {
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
      const named = clause?.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
      const typeOnly =
        clause !== undefined && (clause.isTypeOnly || (clause.name === undefined && named.length > 0 && named.every((element) => element.isTypeOnly)));
      found.push({ specifier: staticString(node.moduleSpecifier), kind: "import", names, typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      const names: string[] | "all" =
        node.exportClause !== undefined && ts.isNamedExports(node.exportClause) ? node.exportClause.elements.map(nameOf) : "all";
      found.push({ specifier: staticString(node.moduleSpecifier), kind: "export", names, typeOnly: node.isTypeOnly });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      found.push({ specifier: staticString(node.moduleReference.expression), kind: "require", names: "all", typeOnly: false });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const argument = node.arguments[0];
      const specifier = argument === undefined ? undefined : staticString(argument);
      if (callee.kind === ts.SyntaxKind.ImportKeyword) found.push({ specifier, kind: "dynamic", names: "all", typeOnly: false });
      else if (ts.isIdentifier(callee) && callee.text === "require") found.push({ specifier, kind: "require", names: "all", typeOnly: false });
      else if (
        (ts.isPropertyAccessExpression(callee) && callee.name.text === "getBuiltinModule") ||
        (ts.isElementAccessExpression(callee) && staticString(callee.argumentExpression) === "getBuiltinModule")
      ) {
        found.push({ specifier, kind: "builtin", names: "all", typeOnly: false });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const SQL_CALLS = new Set(["prepare", "exec", "pragma", "loadExtension", "backup"]);

/** Calls that run SQL (`.prepare`, `.exec`, `.pragma`, ...), by property or statically known element key. */
export function sqlCalls(file: ts.SourceFile): ts.CallExpression[] {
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

/** `db.prepare` (or `{ prepare } = db`, `db["prepare"]`) used as anything but the callee of a direct call: `.bind`, `.call`, an alias, a callback. */
export function sqlReferences(file: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    let name: string | undefined;
    if (ts.isPropertyAccessExpression(node)) name = node.name.text;
    else if (ts.isElementAccessExpression(node)) name = staticString(node.argumentExpression);
    else if (ts.isBindingElement(node)) {
      const key = node.propertyName ?? node.name;
      name = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
    }
    if (name !== undefined && SQL_CALLS.has(name)) {
      const direct = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (!direct) found.push(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

export const normalizeSql = (text: string): string => text.replace(/["`[\]]/g, "").replace(/\s+/g, " ").trim();
const TABLE = String.raw`((?:\w+\.)?[\w?]+)`;
const ALIAS = String.raw`(?: (?:AS )?\w+)?`;
const WRITE = new RegExp(
  [
    String.raw`(INSERT(?: OR \w+)?) INTO ${TABLE}(?=${ALIAS} ?(?:\(|VALUES\b|SELECT\b|DEFAULT\b|WITH\b|$))`,
    String.raw`(REPLACE) INTO ${TABLE}(?=${ALIAS} ?(?:\(|VALUES\b|SELECT\b|DEFAULT\b|WITH\b|$))`,
    String.raw`(UPDATE(?: OR \w+)?) ${TABLE}(?=${ALIAS} SET\b)`,
    String.raw`(DELETE) FROM ${TABLE}(?=${ALIAS} ?(?:WHERE\b|RETURNING\b|ORDER\b|LIMIT\b|;|$))`,
    String.raw`(DROP|ALTER|CREATE(?: (?:TEMP|TEMPORARY|UNIQUE|VIRTUAL))?) (?:TABLE|TRIGGER|INDEX|VIEW)(?: IF (?:NOT )?EXISTS)? ${TABLE}`,
  ].join("|"),
  "gi",
);

/**
 * The tables a piece of SQL text writes to, with the statement kind. Quotes, line breaks, case, a schema prefix
 * (`main.tasks`) and an alias (`tasks AS t`) do not hide them. An upsert (`ON CONFLICT ... DO UPDATE`) is reported as
 * a write of its own, since it changes a row the insert did not create.
 */
export function writesIn(text: string): { kind: string; table: string }[] {
  const writes: { kind: string; table: string }[] = [];
  const sql = normalizeSql(text);
  for (const match of sql.matchAll(WRITE)) {
    const at = match.findIndex((group, index) => index > 0 && group !== undefined);
    const kind = (match[at] ?? "").toUpperCase().replace(/\s+/g, " ");
    const table = (match[at + 1] ?? "").toLowerCase().split(".").pop() ?? "";
    writes.push({ kind: at === 9 ? `${kind} DDL` : at === 1 ? `${kind} INTO` : at === 3 ? "REPLACE INTO" : at === 7 ? "DELETE FROM" : kind, table });
  }
  if (/\bON CONFLICT\b.*\bDO UPDATE\b/i.test(sql)) writes.push({ kind: "UPSERT", table: "(on conflict do update)" });
  if (/\bATTACH(?: DATABASE)? \S+ AS \w+/i.test(sql)) writes.push({ kind: "ATTACH", table: "(database)" });
  return writes;
}

/**
 * SQL rules. A file outside the repository may not run SQL at all. The repository may only INSERT INTO its own tables
 * (no UPDATE, DELETE, REPLACE, INSERT OR ...), and a statement it builds dynamically must start with SELECT.
 * Text in any file that reads like a write to a table of another module is a violation as well.
 */
export function sqlViolations(source: string, isRepository: boolean, ownTables: ReadonlySet<string>): string[] {
  const file = parse(source);
  const violations: string[] = [];
  for (const name of sqlReferences(file)) violations.push(`SQL function used other than as a direct call: ${name}`);
  if (!isRepository) for (const call of sqlCalls(file)) violations.push(`SQL call outside the repository: ${call.expression.getText(file)}`);
  for (const text of textsOf(file)) {
    for (const write of writesIn(text)) {
      if (!isRepository) violations.push(`${write.kind} ${write.table}`);
      else if (write.kind !== "INSERT INTO" || !ownTables.has(write.table)) violations.push(`${write.kind} ${write.table}`);
    }
  }
  if (isRepository) {
    const constants = new Map<string, string>();
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const value = declaration.initializer === undefined ? undefined : staticString(declaration.initializer);
        if (ts.isIdentifier(declaration.name) && value !== undefined) constants.set(declaration.name.text, value);
      }
    }
    for (const call of sqlCalls(file)) {
      const callee = call.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isElementAccessExpression(callee) ? staticString(callee.argumentExpression) : undefined;
      if (name !== "prepare") violations.push(`SQL call other than prepare: ${callee.getText(file)}`);
      const argument = call.arguments[0];
      if (argument === undefined) continue;
      const known = staticString(argument) ?? (ts.isIdentifier(argument) ? constants.get(argument.text) : undefined);
      const first = ts.isTemplateExpression(argument) ? argument.templateSpans[0]?.expression : undefined;
      const head =
        known ??
        (ts.isTemplateExpression(argument)
          ? argument.head.text === "" && first !== undefined && ts.isIdentifier(first)
            ? constants.get(first.text)
            : argument.head.text
          : undefined);
      if (head === undefined || !/^\s*(SELECT|INSERT INTO)\b/i.test(head)) violations.push("SQL the scan cannot read or that is not a SELECT/INSERT");
    }
  }
  return violations;
}

/**
 * Every name in the source that `pattern` (anchored by the caller) matches: identifiers, property and binding names, and
 * every piece of text the code builds or contains, including a key made by `+`, a template, `.join`, `.concat`,
 * `.toLowerCase` or `String.fromCharCode`. Comments do not count.
 */
export function namedUses(source: string, pattern: RegExp): string[] {
  const file = parse(source);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && pattern.test(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const text of textsOf(file)) if (pattern.test(text)) found.push(text);
  return found;
}

/** Whether the source names something in `pattern` as identifier, string, or property (comments do not count). */
export function namesAny(source: string, pattern: RegExp): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && pattern.test(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return found;
}

/** Registered HTTP methods of `app.<method>(...)` and `app["<method>"](...)`, and `app.route`/`app.all` which can register any. */
export function routeMethods(source: string): string[] {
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
export function inputFieldNames(source: string, schemas: readonly string[]): string[] {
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

export const read = (file: string): string => fs.readFileSync(file, "utf8");
