import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ROOT,
  SRC,
  files,
  inputFieldNames,
  modulesOf,
  namesAny,
  parse,
  read,
  rel,
  routeMethods,
  sqlViolations as scanSql,
  staticString,
} from "../../helpers/astKit.js";

/**
 * Architecture rules of MOD-07 step 7a (ADR 0015): a run is born queued from a confirmed, hashed plan and nothing
 * more. The module never starts a session, never dispatches, never decides a permission, never moves a task and never
 * writes a state other than the initial `queued`/`pending`. Every rule works on the syntax tree (see astKit).
 */
const orchestrationFiles = [
  ...files(path.join(SRC, "application/orchestration")),
  ...files(path.join(SRC, "domain/orchestration")),
  path.join(SRC, "http/orchestration.ts"),
  path.join(SRC, "infrastructure/sqlite/orchestrationRepository.ts"),
];
const REPOSITORY_FILE = path.join(SRC, "infrastructure/sqlite/orchestrationRepository.ts");
const OWN_TABLES = new Set([
  "workflow_definitions",
  "workflow_versions",
  "workflow_archivals",
  "run_snapshots",
  "runs",
  "run_nodes",
  "node_attempts",
  "run_state_history",
  "run_node_state_history",
]);
const sqlViolations = (source: string, isRepository: boolean): string[] => scanSql(source, isRepository, OWN_TABLES);

const FORBIDDEN_MODULE = /^(node:)?(child_process|fs|fs\/promises|net|http|https|http2|tls|dgram|cluster|worker_threads|vm|dns|readline|repl|inspector|module|timers|timers\/promises)$/;
const FORBIDDEN_INFRASTRUCTURE = /infrastructure\/(process|filesystem|runtime-adapters)/;
/** The only files of another module's application layer the orchestration may reach, and why. */
const ALLOWED_USE_CASE_FILES = new Set([
  "agents/agentSnapshots", // capture of the agent configuration at start
  "tasks/taskViews", // MOD-04's own evaluation of a dependency (read)
  "collaboration/ports", // the RunLookupPort type
  "permissions/ports", // the RunPolicyPort type
]);
const READ_ONLY_FUNCTION = /^(find|get|list|latest)[A-Z]/;
const OTHER_REPOSITORY = /\/(task|project|agent|runtime|session|approval|collaboration|command|event)[A-Za-z]*Repository(\.js)?$/;

const MODULE_DIRS = "tasks|sessions|agents|projects|runtime|permissions|collaboration";
const DOMAIN_ALLOWED_FILES = new Set(["permissions/actions"]); // classOf: the permission class of a workspace action

/** Violations of the import rules in one source text; the domain is stricter than the application layer. */
function importViolations(source: string, isDomain = false): string[] {
  const violations: string[] = [];
  for (const module of modulesOf(source)) {
    const { specifier } = module;
    if (specifier === undefined) {
      violations.push(`${module.kind} of a module that cannot be read statically`);
      continue;
    }
    if (FORBIDDEN_MODULE.test(specifier)) violations.push(`${module.kind} of ${specifier}`);
    if (FORBIDDEN_INFRASTRUCTURE.test(specifier)) violations.push(`${module.kind} of ${specifier}`);
    if (isDomain && /(^|\/)(infrastructure|application|http|bootstrap)\//.test(specifier)) violations.push(`domain reaches ${specifier}`);
    const other = new RegExp(`^(?:\\.\\.?/)+(?:(?:application|domain)/)?(${MODULE_DIRS})/([A-Za-z]+)(?:\\.js)?$`).exec(specifier);
    if (other !== null) {
      const key = `${other[1]}/${other[2]}`;
      const allowed = isDomain ? DOMAIN_ALLOWED_FILES : ALLOWED_USE_CASE_FILES;
      if (!allowed.has(key) && !/\/Repository$/.test(key)) violations.push(`${module.kind} of ${specifier}`);
    }
    if (OTHER_REPOSITORY.test(specifier)) {
      if (module.names === "all") violations.push(`${module.kind} of all of ${specifier}`);
      else for (const name of module.names) if (!READ_ONLY_FUNCTION.test(name)) violations.push(`${module.kind} of ${specifier}: ${name}`);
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
  "fork",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
  "authorization",
  "approvalGate",
  "workspaceGuard",
  "checkWorkspaceAccess",
  "createWorkspaceGuard",
  "enforce",
  "supervisor",
  "registerPendingStart",
  "createSessionModule",
  "changeTaskStatus",
  "recordFromAgent",
  "recordHandoffFromAgent",
]);

/** Names the code uses (identifiers, property names, element-access keys it can read) that 7a must not contain. */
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

/**
 * The state a `insertRunStateRecord(...)` / `insertNodeStateRecord(...)` call writes: the literal of its `to`
 * property, or "?" when it is not a literal (a computed target is as forbidden as a wrong one).
 */
function writtenStates(source: string): { call: string; to: string }[] {
  const found: { call: string; to: string }[] = [];
  const file = parse(source);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      if (name === "insertRunStateRecord" || name === "insertNodeStateRecord") {
        const record = node.arguments[2];
        let to = "?";
        if (record !== undefined && ts.isObjectLiteralExpression(record)) {
          for (const property of record.properties) {
            if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "to") {
              to = staticString(property.initializer) ?? "?";
            }
          }
        }
        found.push({ call: name, to });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const STATE_WRITERS = /^(insertRunStateRecord|insertNodeStateRecord|insertRun|insertRunNode|insertRunSnapshot)$/;
const BROWSER_FORBIDDEN_FIELD = /^(runId|snapshotId|agentSnapshotId|agentSnapshotIds|state|status|lifecycle|confirmedAt|createdAt|updatedAt|archivedAt|evidence|source|eventId|correlationId|attempt|attempts|sessionId|sessionIds)$/;

describe("the checkers find every rewrite of what they forbid", () => {
  const importSamples: Record<string, string> = {
    "child_process": 'import { spawn } from "node:child_process";',
    "fs": 'import fs from "fs";',
    "timers": 'import { setTimeout } from "node:timers/promises";',
    "dynamic import of fs": 'const fs = await import("node:fs");',
    "require": 'const cp = require("child_process");',
    "process.getBuiltinModule": 'const cp = process.getBuiltinModule("node:child_process");',
    "a computed module": "const m = await import(name);",
    "the session use cases": 'import { startSession } from "../sessions/sessionCommands.js";',
    "the session use cases by the full path": 'import { startSession } from "../../application/sessions/sessionCommands.js";',
    "the session supervisor": 'import { SessionSupervisor } from "../sessions/sessionSupervisor.js";',
    "the permission service": 'import { createAuthorizationService } from "../permissions/authorization.js";',
    "the approval gate": 'import { createApprovalGate } from "../permissions/approvalGate.js";',
    "the task commands": 'import { changeTaskStatus } from "../tasks/taskStatus.js";',
    "the runtime adapters": 'import { x } from "../../infrastructure/runtime-adapters/claude.js";',
    "a write function of another repository": 'import { insertTask } from "../../infrastructure/sqlite/taskRepository.js";',
    "a save function of another repository": 'import { saveAgent } from "../../infrastructure/sqlite/agentRepository.js";',
    "a namespace import of another repository": 'import * as tasks from "../../infrastructure/sqlite/taskRepository.js";',
    "a re-export of another repository": 'export * from "../../infrastructure/sqlite/sessionRepository.js";',
    "a default import of another repository": 'import repo from "../../infrastructure/sqlite/projectRepository";',
    "the task domain": 'import { x } from "../../domain/tasks/taskRules.js";',
    "another file of the permission domain": 'import { x } from "../permissions/policy.js";',
  };
  for (const [name, source] of Object.entries(importSamples)) {
    it(`import rules find: ${name}`, () => {
      expect(importViolations(source).length).toBeGreaterThan(0);
    });
  }

  it("the domain may not reach the application, infrastructure or http layers", () => {
    for (const source of [
      'import { x } from "../../application/commands.js";',
      'import { y } from "../../infrastructure/sqlite/database.js";',
      'import { z } from "../../http/errors.js";',
    ]) {
      expect(importViolations(source, true).length, source).toBeGreaterThan(0);
    }
    expect(importViolations('import { classOf } from "../permissions/actions.js";\nimport { a } from "./graph.js";', true)).toEqual([]);
  });

  it("import rules accept what the module legitimately reads", () => {
    expect(
      importViolations(
        [
          'import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";',
          'import { getProject, getLiveGrant } from "../../infrastructure/sqlite/projectRepository.js";',
          'import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";',
          'import { findTasks, listDependencyRows } from "../../infrastructure/sqlite/taskRepository.js";',
          'import { createAgentSnapshot } from "../agents/agentSnapshots.js";',
          'import { buildDependencies } from "../tasks/taskViews.js";',
          'import type { RunLookupPort } from "../collaboration/ports.js";',
          'import type { RunPolicyPort } from "../permissions/ports.js";',
          'import { insertRun } from "../../infrastructure/sqlite/orchestrationRepository.js";',
          'import { randomUUID } from "node:crypto";',
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  const identifierSamples: Record<string, string> = {
    "a spawn": "spawn(cmd);",
    "a timer": "setInterval(tick, 1000);",
    "a timer as element": 'globalThis["setTimeout"](f, 1);',
    "a concatenated key": 'globalThis["set" + "Timeout"](f, 1);',
    "the supervisor": "deps.supervisor.registerPendingStart(x);",
    "enforce": "authorization.enforce(x);",
    "a task status change": "changeTaskStatus(tx, ctx, req);",
    "the agent message path": "service.recordFromAgent(tx, ctx, m);",
    "a destructuring": "const { execFile } = cp;",
  };
  for (const [name, source] of Object.entries(identifierSamples)) {
    it(`identifier rules find: ${name}`, () => {
      expect(identifierViolations(source).length).toBeGreaterThan(0);
    });
  }

  it("identifier rules ignore comments and prose", () => {
    expect(identifierViolations('// spawn setTimeout enforce\nconst m = "please enforce this";')).toEqual([]);
  });

  it("the state a record writes is read from its `to` literal", () => {
    expect(writtenStates('insertRunStateRecord(tx.db, id, { from: null, to: "queued", step: 1 });')).toEqual([{ call: "insertRunStateRecord", to: "queued" }]);
    expect(writtenStates('repo.insertNodeStateRecord(db, id, { to: "pending" });')).toEqual([{ call: "insertNodeStateRecord", to: "pending" }]);
    expect(writtenStates('insertRunStateRecord(db, id, { to: "comp" + "leted" });')).toEqual([{ call: "insertRunStateRecord", to: "completed" }]);
    expect(writtenStates("insertRunStateRecord(db, id, { to: next });")).toEqual([{ call: "insertRunStateRecord", to: "?" }]);
    expect(writtenStates("insertRunStateRecord(db, id, record);")).toEqual([{ call: "insertRunStateRecord", to: "?" }]);
    expect(writtenStates("const x = 1;")).toEqual([]);
  });

  const sqlSamples: Record<string, string> = {
    "an UPDATE of a run": `db.prepare("UPDATE runs SET goal = 'x'").run();`,
    "a quoted DELETE": `db.prepare('DELETE FROM "run_nodes"').run();`,
    "REPLACE INTO": 'db.prepare("REPLACE INTO runs (a) VALUES (1)").run();',
    "INSERT OR REPLACE": 'db.prepare("INSERT OR REPLACE INTO run_state_history (a) VALUES (1)").run();',
    "a write to another module's table": 'db.prepare("UPDATE tasks SET lifecycle = 1").run();',
    "exec": 'db.exec("DELETE FROM runs");',
    "a concatenated verb": 'db.prepare("UPDA" + "TE runs SET x = 1").run();',
  };
  for (const [name, source] of Object.entries(sqlSamples)) {
    it(`SQL rules find, outside the repository: ${name}`, () => {
      expect(sqlViolations(source, false).length).toBeGreaterThan(0);
    });
  }

  const repositorySamples: Record<string, string> = {
    "an UPDATE of its own table": 'db.prepare("UPDATE runs SET goal = ?").run(x);',
    "a DELETE of its own table": 'db.prepare("DELETE FROM run_state_history").run();',
    "INSERT OR REPLACE into its own table": 'db.prepare("INSERT OR REPLACE INTO runs (a) VALUES (?)").run(x);',
    "a write to another module's table": 'db.prepare("INSERT INTO tasks (a) VALUES (?)").run(x);',
    "a dynamic statement": "db.prepare(sql).run();",
  };
  for (const [name, source] of Object.entries(repositorySamples)) {
    it(`SQL rules find, inside the repository: ${name}`, () => {
      expect(sqlViolations(source, true).length).toBeGreaterThan(0);
    });
  }

  it("a statement built from a module-level SELECT constant is accepted, one built from any other constant is not", () => {
    const select = 'const BASE = "SELECT * FROM runs";\ndb.prepare(`${BASE} WHERE run_id = ?`).get(id);';
    expect(sqlViolations(select, true)).toEqual([]);
    expect(sqlViolations('const BASE = "SELECT * FROM runs";\ndb.prepare(BASE).all();', true)).toEqual([]);
    expect(sqlViolations('const BASE = "DELETE FROM runs";\ndb.prepare(`${BASE} WHERE x`).run();', true).length).toBeGreaterThan(0);
    expect(sqlViolations("db.prepare(`${other} WHERE x`).run();", true).length).toBeGreaterThan(0);
  });

  it("SQL rules accept the repository's own inserts and selects", () => {
    expect(
      sqlViolations(
        ['db.prepare("INSERT INTO runs (a) VALUES (?)").run(x);', "db.prepare(`SELECT * FROM runs ${where}`).all();"].join("\n"),
        true,
      ),
    ).toEqual([]);
  });

  it("route rules find a write method, a route() and a computed key", () => {
    for (const source of ["app.put(p, h);", "app.delete(p, h);", "app.patch(p, h);", 'app["pu" + "t"](p, h);', "app.route({});", "app[m](p, h);"]) {
      expect(routeMethods(source).some((method) => method !== "get" && method !== "post"), source).toBe(true);
    }
  });
});

const STRICT_SCHEMAS = new Set([
  "workflowNodeSchema",
  "workflowEdgeSchema",
  "workflowContentSchema",
  "createWorkflowInputSchema",
  "updateWorkflowInputSchema",
  "archiveWorkflowInputSchema",
  "retryPolicySchema",
  "planRequestSchema",
  "startRunInputSchema",
  "listWorkflowsQuerySchema",
  "listRunsQuerySchema",
]);

describe("MOD-07 source scan", () => {
  it("sees the whole module", () => {
    expect(orchestrationFiles.length).toBeGreaterThan(12);
    for (const file of orchestrationFiles) expect(fs.existsSync(file), file).toBe(true);
  });

  it("reaches no shell, filesystem, process or timer; reads other modules only through read functions and a short list of files", () => {
    for (const file of orchestrationFiles) {
      expect(importViolations(read(file), rel(file).includes("/domain/")), rel(file)).toEqual([]);
    }
  });

  it("names no way to start a session, dispatch, decide a permission, move a task or schedule anything", () => {
    for (const file of orchestrationFiles) expect(identifierViolations(read(file)), rel(file)).toEqual([]);
  });

  it("runs SQL only in its repository, which only inserts into its own tables and selects", () => {
    for (const file of orchestrationFiles) expect(sqlViolations(read(file), file === REPOSITORY_FILE), rel(file)).toEqual([]);
  });

  it("writes only the initial states: the single writer of state records writes queued (run) and pending (node), nothing else", () => {
    const writers = files(SRC).filter((file) => namesAny(read(file), STATE_WRITERS).length > 0);
    expect(writers.map(rel).sort()).toEqual([
      "src/server/application/orchestration/runCommands.ts",
      "src/server/infrastructure/sqlite/orchestrationRepository.ts",
    ]);
    const states = writtenStates(read(path.join(SRC, "application/orchestration/runCommands.ts")));
    expect(states.sort((a, b) => a.call.localeCompare(b.call))).toEqual([
      { call: "insertNodeStateRecord", to: "pending" },
      { call: "insertRunStateRecord", to: "queued" },
    ]);
  });

  it("names the state `completed` nowhere in the code that writes: 7a cannot reach it", () => {
    for (const file of files(path.join(SRC, "application/orchestration")).concat(path.join(SRC, "http/orchestration.ts"))) {
      expect(namesAny(read(file), /^completed$/), rel(file)).toEqual([]);
    }
  });

  it("only the domain state machine defines transitions, and it has no entry that leaves a terminal state", () => {
    const machine = read(path.join(SRC, "domain/orchestration/stateMachine.ts"));
    expect(namesAny(machine, /^(RUN_TRANSITIONS|NODE_TRANSITIONS)$/).length).toBeGreaterThan(0);
    for (const file of orchestrationFiles) {
      if (file.endsWith("stateMachine.ts")) continue;
      expect(namesAny(read(file), /^(RUN_TRANSITIONS|NODE_TRANSITIONS|isAllowedRunTransition|isAllowedNodeTransition|checkRunTransition|checkNodeTransition)$/), rel(file)).toEqual([]);
    }
  });

  it("the HTTP file registers reads and the one plan computation; it writes nothing and runs no command", () => {
    const source = read(path.join(SRC, "http/orchestration.ts"));
    const methods = routeMethods(source);
    expect(methods.length).toBeGreaterThan(0);
    expect([...new Set(methods)].sort()).toEqual(["get", "post"]);
    expect(methods.filter((method) => method === "post")).toHaveLength(1);
    expect(
      namesAny(
        source,
        /^(withTransaction|executeCommand|appendEvent|createAgentSnapshot|appendOrchestrationEvent|insert[A-Z]\w*|save[A-Z]\w*|defineCommand)$/,
      ),
    ).toEqual([]);
    const app = parse(source);
    const posts: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "post") {
        posts.push(node.arguments[0]?.getText(app) ?? "?");
      }
      ts.forEachChild(node, visit);
    };
    visit(app);
    expect(posts).toEqual(["WORKFLOW_PLAN_PATH"]);
  });

  it("the plan computation is a read: the plan service neither writes SQL nor appends an event", () => {
    const source = read(path.join(SRC, "application/orchestration/planService.ts"));
    expect(namesAny(source, /^(appendEvent|appendOrchestrationEvent|withTransaction|insert[A-Z]\w*|save[A-Z]\w*|enforce)$/)).toEqual([]);
  });

  it("the browser inputs have no field the server owns (ids, state, timestamps, evidence, source)", () => {
    const contract = read(path.join(ROOT, "src/shared/contracts/orchestration.ts"));
    for (const schema of [
      "createWorkflowInputSchema",
      "updateWorkflowInputSchema",
      "archiveWorkflowInputSchema",
      "planRequestSchema",
      "startRunInputSchema",
    ]) {
      const names = inputFieldNames(contract, [schema]);
      expect(names.length, schema).toBeGreaterThan(0);
      expect(names.filter((name) => BROWSER_FORBIDDEN_FIELD.test(name)), schema).toEqual([]);
    }
    const start = inputFieldNames(contract, ["startRunInputSchema"]);
    expect(start).toEqual(expect.arrayContaining(["planHash", "confirmed", "concurrencyLimit", "retryPolicy", "agentIds"]));
  });

  it("every input is a strict object: an unknown field is rejected, not ignored", () => {
    const contract = read(path.join(ROOT, "src/shared/contracts/orchestration.ts"));
    const file = parse(contract);
    const loose: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        STRICT_SCHEMAS.has(node.name.text) &&
        node.initializer !== undefined
      ) {
        const text = node.initializer.getText(file);
        if (!text.startsWith("z.strictObject(") && !text.includes(".strictObject(")) loose.push(node.name.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(loose).toEqual([]);
    const seen: string[] = [];
    const collect = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && STRICT_SCHEMAS.has(node.name.text)) seen.push(node.name.text);
      ts.forEachChild(node, collect);
    };
    collect(file);
    expect(seen.sort()).toEqual([...STRICT_SCHEMAS].sort());
  });
});
