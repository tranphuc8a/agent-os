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
  namedUses,
  namesAny,
  parse,
  read,
  rel,
  routeMethods,
  sqlViolations as scanSql,
  staticString,
  textsOf,
  writesIn,
} from "../../helpers/astKit.js";

/**
 * Architecture rules of MOD-07 (ADR 0015 and 0016): a run is born queued from a confirmed, hashed plan; the in-process
 * scheduler moves it only through the domain state machine and dispatches only through a port the sessions module
 * implements. The module never starts a session itself, never decides a permission, never moves a task, and writes a
 * state only through the two repository writers (literals in the run commands, plans of the domain elsewhere).
 * Every rule works on the syntax tree (see astKit). Imports are an ALLOWLIST per layer: whatever is not named below
 * is refused, so a new path to anywhere (a nested directory, a `.ts` specifier, the container, the HTTP layer) fails
 * until someone decides on purpose that it is allowed.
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
  "node_attempt_state_history",
  "run_controls",
  "run_control_outcomes",
  "run_node_blocker_history",
  "run_dispatch_gate_history",
  "node_retry_authorizations",
  "node_instructions",
  "run_abandonments",
]);
/** `active_run_tasks` and `active_run_attempts` are kept by triggers only: no code of the module writes them, and no other module may either. */
const ORCHESTRATION_TABLES = new Set([...OWN_TABLES, "active_run_tasks", "active_run_attempts"]);
const SCHEDULER_FILE = path.join(SRC, "application/orchestration/scheduler.ts");
const STEPS_FILE = path.join(SRC, "application/orchestration/schedulerSteps.ts");
const PORTS_FILE = path.join(SRC, "application/orchestration/schedulerPorts.ts");
const CONTROLS_FILE = path.join(SRC, "application/orchestration/runControlCommands.ts");
const STOP_FILE = path.join(SRC, "application/orchestration/runStop.ts");
const ABANDON_FILE = path.join(SRC, "application/orchestration/runAbandon.ts");
const RECOVERY_FILE = path.join(SRC, "application/orchestration/recovery.ts");
/** The only timers of the module: a sweep and a deferred wake-up, both in the one file that owns the loop. */
const SCHEDULER_TIMERS = /^(setInterval|setImmediate)$/i;
const sqlViolations = (source: string, isRepository: boolean): string[] => scanSql(source, isRepository, OWN_TABLES);

type Layer = "domain" | "application" | "http" | "repository";
type Policy = {
  /** Directories whose files may be imported as a whole. */
  prefixes: readonly string[];
  /** Single files (path from the repository root, no extension) that may be imported. */
  targets: ReadonlySet<string>;
  /** Files that may be imported for their types only. */
  typeOnlyTargets: ReadonlySet<string>;
  packages: ReadonlySet<string>;
  typeOnlyPackages: ReadonlySet<string>;
};

const S = "src/server";
const CONTRACTS = "src/shared/contracts/index";
const READ_ONLY_REPOSITORIES = new Set(["agentRepository", "taskRepository", "projectRepository", "runtimeRepository", "sessionRepository"].map((name) => `${S}/infrastructure/sqlite/${name}`));
const READ_ONLY_FUNCTION = /^(find|get|list|latest)[A-Z]/;
const set = (...values: string[]): ReadonlySet<string> => new Set(values);

const POLICIES: Record<Layer, Policy> = {
  domain: {
    prefixes: [`${S}/domain/orchestration/`],
    targets: set(`${S}/domain/permissions/actions`, CONTRACTS), // classOf: the permission class of a workspace action
    typeOnlyTargets: set(),
    packages: set(),
    typeOnlyPackages: set(),
  },
  application: {
    prefixes: [`${S}/application/orchestration/`, `${S}/domain/orchestration/`],
    targets: set(
      CONTRACTS,
      `${S}/application/commands`,
      `${S}/application/unitOfWork`,
      `${S}/application/canonicalJson`,
      `${S}/application/agents/agentSnapshots`, // capture of the agent configuration at start
      `${S}/application/tasks/taskViews`, // MOD-04's own evaluation of a dependency (read)
      `${S}/application/collaboration/ports`, // the RunLookupPort type
      `${S}/application/permissions/ports`, // the RunPolicyPort type
      `${S}/domain/sessions/lifecycle`, // MOD-05's own rule for a session that may still have a process (read)
      `${S}/infrastructure/sqlite/orchestrationRepository`,
      ...READ_ONLY_REPOSITORIES,
    ),
    typeOnlyTargets: set(`${S}/infrastructure/sqlite/database`, `${S}/infrastructure/sqlite/eventJournal`),
    packages: set("node:crypto", "zod"),
    typeOnlyPackages: set(),
  },
  http: {
    prefixes: [],
    targets: set(
      CONTRACTS,
      `${S}/application/orchestration/index`,
      `${S}/application/orchestration/orchestrationSupport`,
      `${S}/http/errors`,
      `${S}/infrastructure/sqlite/orchestrationRepository`,
    ),
    typeOnlyTargets: set(`${S}/infrastructure/sqlite/database`),
    packages: set("zod"),
    typeOnlyPackages: set("fastify"),
  },
  repository: {
    prefixes: [],
    targets: set(CONTRACTS, `${S}/domain/orchestration/stateMachine`),
    typeOnlyTargets: set(`${S}/infrastructure/sqlite/database`),
    packages: set("zod"),
    typeOnlyPackages: set(),
  },
};

const layerOf = (relative: string): Layer => {
  if (relative.startsWith(`${S}/domain/orchestration/`)) return "domain";
  if (relative.startsWith(`${S}/application/orchestration/`)) return "application";
  if (relative === `${S}/http/orchestration.ts`) return "http";
  if (relative === `${S}/infrastructure/sqlite/orchestrationRepository.ts`) return "repository";
  throw new Error(`not a MOD-07 file: ${relative}`);
};

const SAMPLE_FILES: Record<Layer, string> = {
  domain: path.join(SRC, "domain/orchestration/plan.ts"),
  application: path.join(SRC, "application/orchestration/runCommands.ts"),
  http: path.join(SRC, "http/orchestration.ts"),
  repository: REPOSITORY_FILE,
};

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** The file a relative specifier points at, as a path from the repository root without extension; undefined for a package or anything not relative. */
function importTarget(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  return rel(path.resolve(path.dirname(fromFile), specifier)).replace(SOURCE_EXTENSION, "");
}

/** Violations of the import allowlist of the layer `file` belongs to. */
function importViolations(source: string, layer: Layer = "application"): string[] {
  const file = SAMPLE_FILES[layer];
  const policy = POLICIES[layer];
  const violations: string[] = [];
  for (const module of modulesOf(source)) {
    const { specifier } = module;
    if (module.kind === "dynamic" || module.kind === "require" || module.kind === "builtin") {
      violations.push(`${module.kind} ${specifier ?? "(not a literal)"}`);
      continue;
    }
    if (specifier === undefined) {
      violations.push(`${module.kind} of a module that cannot be read statically`);
      continue;
    }
    const target = importTarget(file, specifier);
    if (target === undefined) {
      if (!policy.packages.has(specifier) && !(module.typeOnly && policy.typeOnlyPackages.has(specifier))) violations.push(`${module.kind} of ${specifier}`);
      continue;
    }
    const whole = policy.prefixes.some((prefix) => target.startsWith(prefix)) || policy.targets.has(target);
    if (!whole && !(module.typeOnly && policy.typeOnlyTargets.has(target))) {
      violations.push(`${module.kind} of ${specifier} (${target})`);
      continue;
    }
    if (READ_ONLY_REPOSITORIES.has(target) && !module.typeOnly) {
      if (module.names === "all") violations.push(`${module.kind} of all of ${specifier}`);
      else for (const name of module.names) if (!READ_ONLY_FUNCTION.test(name)) violations.push(`${module.kind} of ${specifier}: ${name}`);
    }
  }
  return violations;
}

/**
 * Names that mean a way out of the module: processes, timers, other modules' decisions, the global object, dynamic
 * code, ways to build or reach a property by a name made at run time, and the host's own back doors.
 */
const FORBIDDEN_NAMES = new RegExp(
  `^(?:${[
    "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork",
    "setTimeout", "setInterval", "setImmediate", "queueMicrotask", "nextTick",
    "authorization", "approvalGate", "workspaceGuard", "checkWorkspaceAccess", "createWorkspaceGuard", "enforce",
    "supervisor", "registerPendingStart", "createSessionModule", "changeTaskStatus", "recordFromAgent", "recordHandoffFromAgent",
    "container", "sessions", "systemCommands",
    "getBuiltinModule", "require", "module", "process", "globalThis", "global", "eval", "Function", "constructor", "__proto__",
    "Reflect", "Proxy", "getPrototypeOf", "setPrototypeOf", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors",
    "binding", "_linkedBinding", "dlopen", "kill", "reallyExit", "Atomics", "SharedArrayBuffer", "AbortSignal", "WebAssembly", "Worker",
    "fromCharCode", "fromCodePoint", "atob", "btoa", "Buffer", "fetch", "WebSocket",
  ].join("|")})$`,
  "i",
);

/** Forbidden names (see FORBIDDEN_NAMES, also when built with `+`, a template, `.join`, `.toLowerCase`, ...) and `import.meta`. */
function identifierViolations(source: string): string[] {
  const violations = namedUses(source, FORBIDDEN_NAMES);
  const visit = (node: ts.Node): void => {
    if (ts.isMetaProperty(node)) violations.push("import.meta");
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return violations;
}

/** Any way to write the state `completed`: as a name or as text, in any case, however it was put together. */
const completedUses = (source: string): string[] => namedUses(source, /^completed$/i);

const TRANSITION_WRITERS = new Set(["appendRunTransition", "appendNodeTransition"]);

/**
 * The state a `appendRunTransition(...)` / `appendNodeTransition(...)` call writes: the literal of the `to` property
 * of its third argument, or "?" when it is not a literal (a computed target is as forbidden as a wrong one).
 */
function writtenStates(source: string): { call: string; to: string }[] {
  const found: { call: string; to: string }[] = [];
  const file = parse(source);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      if (name !== undefined && TRANSITION_WRITERS.has(name)) {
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

/** The source text of the `to` property of the record each transition writer is called with. */
function transitionTargets(source: string): string[] {
  const found: string[] = [];
  const file = parse(source);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && TRANSITION_WRITERS.has(node.expression.text)) {
      const record = node.arguments[2];
      let target = "?";
      if (record !== undefined && ts.isObjectLiteralExpression(record)) {
        for (const property of record.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "to") target = property.initializer.getText(file);
        }
      }
      found.push(target);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The number of arguments of each call of a transition writer (the fourth is the proof of completion). */
function transitionArgumentCounts(source: string): number[] {
  const found: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && TRANSITION_WRITERS.has(node.expression.text)) found.push(node.arguments.length);
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return found;
}

/** Writes to a table of the module in source that is not part of the module. */
function foreignWrites(source: string): string[] {
  const found: string[] = [];
  for (const text of textsOf(parse(source))) for (const write of writesIn(text)) if (ORCHESTRATION_TABLES.has(write.table)) found.push(`${write.kind} ${write.table}`);
  return found;
}

const STATE_WRITERS = /^(appendRunTransition|appendNodeTransition|insertRun|insertRunNode|insertRunSnapshot)$/;
/** The two controls name the run they act on; no other input may carry an id the server owns. */
const TARGETS_A_RUN = new Set(["pauseRunInputSchema", "resumeRunInputSchema", "stopRunInputSchema", "retryNodeInputSchema", "instructNodeInputSchema"]);
const BROWSER_FORBIDDEN_FIELD = /^(runId|snapshotId|agentSnapshotId|agentSnapshotIds|state|status|lifecycle|confirmedAt|createdAt|updatedAt|archivedAt|evidence|source|eventId|correlationId|attempt|attempts|sessionId|sessionIds)$/;

describe("the checkers find every rewrite of what they forbid", () => {
  const importSamples: Record<string, [string, Layer?]> = {
    "child_process": ['import { spawn } from "node:child_process";'],
    "fs": ['import fs from "fs";'],
    "timers": ['import { setTimeout } from "node:timers/promises";'],
    "dynamic import of fs": ['const fs = await import("node:fs");'],
    "require": ['const cp = require("child_process");'],
    "import equals require": ['import cp = require("child_process");'],
    "process.getBuiltinModule": ['const cp = process.getBuiltinModule("node:child_process");'],
    "a computed module": ["const m = await import(name);"],
    "the DI container": ['import { createContainer } from "../../bootstrap/container.js";'],
    "the DI container by a longer path": ['import { createContainer } from "../../../server/bootstrap/container.js";'],
    "the system commands": ['import { runSystemCommand } from "../systemCommands.js";'],
    "the HTTP error mapping, from the application layer": ['import { sendError } from "../../http/errors.js";'],
    "the infrastructure database as a value": ['import { openDatabase } from "../../infrastructure/sqlite/database.js";'],
    "the infrastructure database by a nested path": ['import { x } from "../../infrastructure/sqlite/sub/database.js";'],
    "the session use cases": ['import { startSession } from "../sessions/sessionCommands.js";'],
    "the session use cases by the full path": ['import { startSession } from "../../application/sessions/sessionCommands.js";'],
    "a nested directory of another module": ['import { x } from "../sessions/sub/x.js";'],
    "a nested directory deeper than the module": ['import { x } from "../../application/sessions/deep/er/x.js";'],
    "a .ts specifier of another module": ['import { startSession } from "../sessions/sessionCommands.ts";'],
    "an extensionless specifier of another module": ['import { startSession } from "../sessions/sessionCommands";'],
    "an upper-case extension": ['import { x } from "../sessions/sessionCommands.JS";'],
    "a query suffix": ['import { x } from "../sessions/sessionCommands.js?x=1";'],
    "an absolute path": ['import { x } from "/etc/x.js";'],
    "a file: URL": ['import { x } from "file:///x.js";'],
    "a package": ['import { x } from "left-pad";'],
    "the session supervisor": ['import { SessionSupervisor } from "../sessions/sessionSupervisor.js";'],
    "the permission service": ['import { createAuthorizationService } from "../permissions/authorization.js";'],
    "the approval gate": ['import { createApprovalGate } from "../permissions/approvalGate.js";'],
    "the task commands": ['import { changeTaskStatus } from "../tasks/taskStatus.js";'],
    "the runtime adapters": ['import { x } from "../../infrastructure/runtime-adapters/claude.js";'],
    "the process infrastructure": ['import { x } from "../../infrastructure/process/supervisor.js";'],
    "the filesystem infrastructure": ['import { x } from "../../infrastructure/filesystem/files.js";'],
    "a write function of another repository": ['import { insertTask } from "../../infrastructure/sqlite/taskRepository.js";'],
    "a save function of another repository": ['import { saveAgent } from "../../infrastructure/sqlite/agentRepository.js";'],
    "a namespace import of another repository": ['import * as tasks from "../../infrastructure/sqlite/taskRepository.js";'],
    "a re-export of another repository": ['export * from "../../infrastructure/sqlite/collaborationRepository.js";'],
    "a default import of another repository": ['import repo from "../../infrastructure/sqlite/projectRepository";'],
    "a repository that is not on the list": ['import { findMessage } from "../../infrastructure/sqlite/collaborationRepository.js";'],
    "the task domain": ['import { x } from "../../domain/tasks/taskRules.js";'],
    "another file of the permission domain": ['import { x } from "../permissions/policy.js";'],
    "the application layer from the domain": ['import { x } from "../../application/commands.js";', "domain"],
    "the infrastructure from the domain": ['import { y } from "../../infrastructure/sqlite/database.js";', "domain"],
    "the HTTP layer from the domain": ['import { z } from "../../http/errors.js";', "domain"],
    "node:crypto from the domain": ['import { randomUUID } from "node:crypto";', "domain"],
    "fastify as a value": ['import fastify from "fastify";', "http"],
    "the repository's write functions from the HTTP layer are reachable only through the one repository file, not its neighbours": ['import { x } from "../infrastructure/sqlite/taskRepository.js";', "http"],
    "the application commands from the HTTP layer": ['import { x } from "../application/orchestration/runCommands.js";', "http"],
    "the DI container from the HTTP layer": ['import { x } from "../bootstrap/container.js";', "http"],
    "the event journal from the repository": ['import { x } from "./eventJournal.js";', "repository"],
    "the task repository from the repository": ['import { x } from "./taskRepository.js";', "repository"],
    "the use cases from the repository": ['import { x } from "../../application/orchestration/runCommands.js";', "repository"],
    "node:fs from the repository": ['import fs from "node:fs";', "repository"],
  };
  for (const [name, [source, layer]] of Object.entries(importSamples)) {
    it(`import rules find: ${name}`, () => {
      expect(importViolations(source, layer).length).toBeGreaterThan(0);
    });
  }

  it("import rules accept what each layer legitimately reads, including type-only imports", () => {
    expect(
      importViolations(
        [
          'import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";',
          'import { getProject, getLiveGrant } from "../../infrastructure/sqlite/projectRepository.js";',
          'import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";',
          'import { findTasks, listDependencyRows } from "../../infrastructure/sqlite/taskRepository.js";',
          'import type { AgentConfig } from "../../infrastructure/sqlite/agentRepository.js";',
          'import { createAgentSnapshot } from "../agents/agentSnapshots.js";',
          'import { buildDependencies } from "../tasks/taskViews.js";',
          'import type { RunLookupPort } from "../collaboration/ports.js";',
          'import type { RunPolicyPort } from "../permissions/ports.js";',
          'import { appendRunTransition } from "../../infrastructure/sqlite/orchestrationRepository.js";',
          'import type { Db } from "../../infrastructure/sqlite/database.js";',
          'import { type StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";',
          'import { checkRunTransition } from "../../domain/orchestration/stateMachine.js";',
          'import { startRun } from "./runCommands.js";',
          'import { randomUUID } from "node:crypto";',
          'import { z } from "zod";',
        ].join("\n"),
      ),
    ).toEqual([]);
    expect(importViolations('import { classOf } from "../permissions/actions.js";\nimport { a } from "./graph.js";', "domain")).toEqual([]);
    expect(
      importViolations(
        [
          'import type { FastifyInstance } from "fastify";',
          'import { z } from "zod";',
          'import { sendError } from "./errors.js";',
          'import { createOrchestrationRoutes } from "../application/orchestration/index.js";',
          'import type { Db } from "../infrastructure/sqlite/database.js";',
        ].join("\n"),
        "http",
      ),
    ).toEqual([]);
    expect(importViolations('import { checkNodeTransition } from "../../domain/orchestration/stateMachine.js";\nimport type { Db } from "./database.js";', "repository")).toEqual([]);
  });

  const nameSamples: Record<string, string> = {
    "a spawn": "spawn(cmd);",
    "a timer": "setInterval(tick, 1000);",
    "a timer as element": 'globalThis["setTimeout"](f, 1);',
    "a concatenated key": 'x["set" + "Timeout"](f, 1);',
    "a key built by join": 'x[["get", "BuiltinModule"].join("")]("fs");',
    "a key built by concat": 'x["get".concat("BuiltinModule")]("fs");',
    "a key built from char codes": "x[String.fromCharCode(101, 118, 97, 108)](code);",
    "a key built in a template": "x[`set${'Timeout'}`](f);",
    "a key in the wrong case fixed by toLowerCase": 'x["GETBUILTINMODULE".toLowerCase()]("fs");',
    "Reflect.get": 'Reflect.get(host, key)("fs");',
    "Reflect.apply of getBuiltinModule": 'Reflect.apply(process.getBuiltinModule, process, ["fs"]);',
    "getBuiltinModule through an alias": 'const g = process.getBuiltinModule;\ng("fs");',
    "getBuiltinModule through a destructuring": 'const { getBuiltinModule: g } = process;\ng("fs");',
    "getBuiltinModule through a destructuring that keeps the name": 'const { getBuiltinModule } = x;\ngetBuiltinModule("fs");',
    "getBuiltinModule as element": 'x["getBuiltinModule"]("fs");',
    "eval": "eval(code);",
    "indirect eval": "(0, eval)(code);",
    "new Function": 'const f = new Function("return 1");',
    "Function called": 'Function("return 1")();',
    "the constructor chain": '(() => {}).constructor("return process")();',
    "__proto__": "x.__proto__.y = 1;",
    "process.binding": 'process.binding("fs");',
    "process.kill": "process.kill(pid);",
    "process as alias": "const p = process;",
    "globalThis": "const g = globalThis;",
    "global": "global.x = 1;",
    "AbortSignal.timeout": "AbortSignal.timeout(1000);",
    "Atomics.waitAsync": "Atomics.waitAsync(a, 0, 0);",
    "process.nextTick": "process.nextTick(f);",
    "nextTick as element": 'x["next" + "Tick"](f);',
    "queueMicrotask": "queueMicrotask(f);",
    "the container's sessions": "container.sessions.start(x);",
    "the container's sessions by element": 'deps["container"]["sessions"].start(x);',
    "getPrototypeOf": "Object.getPrototypeOf(db);",
    "Proxy": "new Proxy(a, b);",
    "Buffer decoding a name": 'Buffer.from("ZXZhbA==", "base64");',
    "atob": 'atob("ZXZhbA==");',
    "fetch": 'fetch("http://x");',
    "import.meta": "const url = import.meta.url;",
    "the supervisor": "deps.supervisor.registerPendingStart(x);",
    "enforce": "authorization.enforce(x);",
    "a task status change": "changeTaskStatus(tx, ctx, req);",
    "the agent message path": "service.recordFromAgent(tx, ctx, m);",
    "a destructuring": "const { execFile } = cp;",
    "a session started through the supervisor": "supervisor.registerPendingStart(x);",
    "an authorization call": "authorization.enforce(ctx, x);",
    "a timeout": "setTimeout(f, 10);",
  };
  for (const [name, source] of Object.entries(nameSamples)) {
    it(`name rules find: ${name}`, () => {
      expect(identifierViolations(source).length).toBeGreaterThan(0);
    });
  }

  it("name rules ignore comments, prose and names that only contain a forbidden word", () => {
    expect(identifierViolations('// spawn setTimeout enforce process eval\nconst m = "please enforce this";')).toEqual([]);
    expect(identifierViolations("const processed = execution.processNode(node); const moduleName = 1; const sessionIds = [];")).toEqual([]);
  });

  const completedSamples: Record<string, string> = {
    "the literal": 'const s = "completed";',
    "another case": 'const s = "COMPLETED";',
    "a concatenation": 'const s = "comp" + "leted";',
    "a template": "const s = `comp${'leted'}`;",
    "toLowerCase": 'const s = "Completed".toLowerCase();',
    "join": 'const s = ["comp", "leted"].join("");',
    "concat": 'const s = "comp".concat("leted");',
    "char codes": "const s = String.fromCharCode(99, 111, 109, 112, 108, 101, 116, 101, 100);",
    "an alias of the identifier": "const completed = x;",
    "a destructuring": "const { completed } = states;",
    "a destructuring with a rename": "const { completed: done } = states;",
    "a property access": "states.completed;",
    "an element access": 'states["compl" + "eted"];',
  };
  for (const [name, source] of Object.entries(completedSamples)) {
    it(`the completed rule finds: ${name}`, () => {
      expect(completedUses(source).length).toBeGreaterThan(0);
    });
  }

  it("the completed rule ignores other states and words that only contain it", () => {
    expect(completedUses('const s = "cancelled"; const completion = 1; const notCompleted = 2; const m = "the run is completed later";')).toEqual([]);
  });

  it("the state a record writes is read from its `to` literal", () => {
    expect(writtenStates('appendRunTransition(tx.db, id, { to: "queued", source: "user" });')).toEqual([{ call: "appendRunTransition", to: "queued" }]);
    expect(writtenStates('repo.appendNodeTransition(db, id, { to: "pending" });')).toEqual([{ call: "appendNodeTransition", to: "pending" }]);
    expect(writtenStates('appendRunTransition(db, id, { to: "comp" + "leted" });')).toEqual([{ call: "appendRunTransition", to: "completed" }]);
    expect(writtenStates('appendRunTransition(db, id, { to: "COMPLETED".toLowerCase() });')).toEqual([{ call: "appendRunTransition", to: "completed" }]);
    expect(writtenStates("appendRunTransition(db, id, { to: next });")).toEqual([{ call: "appendRunTransition", to: "?" }]);
    expect(writtenStates("appendRunTransition(db, id, { ...record });")).toEqual([{ call: "appendRunTransition", to: "?" }]);
    expect(writtenStates("appendRunTransition(db, id, record);")).toEqual([{ call: "appendRunTransition", to: "?" }]);
    expect(writtenStates("const x = 1;")).toEqual([]);
  });

  it("the transition helpers read the target expression and the number of arguments of a writer call", () => {
    expect(transitionTargets("appendNodeTransition(db, id, { to: step.to, source: s }, proof);")).toEqual(["step.to"]);
    expect(transitionTargets('appendRunTransition(db, id, { to: "queued" });')).toEqual(['"queued"']);
    expect(transitionTargets("appendRunTransition(db, id, record);")).toEqual(["?"]);
    expect(transitionArgumentCounts("appendNodeTransition(db, id, r, proof); appendRunTransition(db, id, r);")).toEqual([4, 3]);
  });

  it("the scheduler timers are found when used anywhere but the scheduler file", () => {
    for (const source of ["setImmediate(f);", "setInterval(f, 1);", 'x["set" + "Immediate"](f);']) {
      expect(namedUses(source, SCHEDULER_TIMERS).length, source).toBeGreaterThan(0);
    }
  });

  const sqlSamples: Record<string, string> = {
    "an UPDATE of a run": `db.prepare("UPDATE runs SET goal = 'x'").run();`,
    "a quoted DELETE": `db.prepare('DELETE FROM "run_nodes"').run();`,
    "REPLACE INTO": 'db.prepare("REPLACE INTO runs (a) VALUES (1)").run();',
    "INSERT OR REPLACE": 'db.prepare("INSERT OR REPLACE INTO run_state_history (a) VALUES (1)").run();',
    "a write to another module's table": 'db.prepare("UPDATE tasks SET lifecycle = 1").run();',
    "a schema-qualified INSERT": 'db.prepare("INSERT INTO main.tasks (a) VALUES (1)").run();',
    "an INSERT with an alias": 'db.prepare("INSERT INTO tasks AS t (a) VALUES (1)").run();',
    "an UPDATE with an alias": 'db.prepare("UPDATE tasks AS t SET a = 1").run();',
    "a DELETE with an alias": 'db.prepare("DELETE FROM tasks AS t WHERE 1").run();',
    "an upsert": 'db.prepare("INSERT INTO tasks (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET a = 2").run();',
    "a DROP TRIGGER": 'db.exec("DROP TRIGGER run_nodes_frozen");',
    "an ATTACH": "db.exec(\"ATTACH DATABASE 'x.db' AS other\");",
    "exec": 'db.exec("DELETE FROM runs");',
    "a concatenated verb": 'db.prepare("UPDA" + "TE runs SET x = 1").run();',
    "a verb made by join": 'db.prepare(["UPDATE", "runs SET x = 1"].join(" ")).run();',
    "prepare with bind": "const p = db.prepare.bind(db);",
    "prepare with call on the prototype": "Object.getPrototypeOf(db).prepare.call(db, sql);",
    "prepare as an alias": "const prepare = db.prepare;",
    "prepare destructured": "const { prepare } = db;",
    "prepare by element": 'const p = db["prepare"];',
    "prepare by a built key": 'db[["pre", "pare"].join("")](sql).run();',
  };
  for (const [name, source] of Object.entries(sqlSamples)) {
    it(`SQL rules find, outside the repository: ${name}`, () => {
      expect(sqlViolations(source, false).length).toBeGreaterThan(0);
    });
  }

  const repositorySamples: Record<string, string> = {
    "an UPDATE of its own table": 'db.prepare("UPDATE runs SET goal = ?").run(x);',
    "an UPDATE with an alias": 'db.prepare("UPDATE runs AS r SET goal = ?").run(x);',
    "a DELETE of its own table": 'db.prepare("DELETE FROM run_state_history").run();',
    "INSERT OR REPLACE into its own table": 'db.prepare("INSERT OR REPLACE INTO runs (a) VALUES (?)").run(x);',
    "an upsert into its own table": 'db.prepare("INSERT INTO runs (a) VALUES (?) ON CONFLICT (a) DO UPDATE SET a = 2").run(x);',
    "a write to another module's table": 'db.prepare("INSERT INTO tasks (a) VALUES (?)").run(x);',
    "a schema-qualified write to another module's table": 'db.prepare("INSERT INTO main.tasks (a) VALUES (?)").run(x);',
    "an aliased write to another module's table": 'db.prepare("INSERT INTO tasks AS t (a) VALUES (?)").run(x);',
    "a write to the trigger-kept table": 'db.prepare("INSERT INTO active_run_tasks (task_id) VALUES (?)").run(x);',
    "a write to the trigger-kept attempt claim": 'db.prepare("INSERT INTO active_run_attempts (node_id) VALUES (?)").run(x);',
    "an UPDATE of the append-only attempt history": 'db.prepare("UPDATE node_attempt_state_history SET to_state = ?").run(x);',
    "a DELETE of the gate history": 'db.prepare("DELETE FROM run_dispatch_gate_history").run();',
    "an UPDATE of a control outcome": 'db.prepare("UPDATE run_control_outcomes SET outcome = ?").run(x);',
    "a dynamic statement": "db.prepare(sql).run();",
    "prepare with bind": "const p = db.prepare.bind(db);",
    "prepare with call on the prototype": "Object.getPrototypeOf(db).prepare.call(db, sql);",
    "prepare destructured": "const { prepare } = db;",
    "exec": 'db.exec("INSERT INTO runs (a) VALUES (1)");',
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
        [
          'db.prepare("INSERT INTO runs (a) VALUES (?)").run(x);',
          'db.prepare("INSERT INTO run_state_history (a) VALUES (?) ON CONFLICT DO NOTHING").run(x);',
          "db.prepare(`SELECT * FROM runs ${where}`).all();",
          'const row = db.prepare("SELECT 1").get();',
        ].join("\n"),
        true,
      ),
    ).toEqual([]);
  });

  it("another module's source may not write the module's tables, in any rewrite", () => {
    for (const source of [
      'db.prepare("UPDATE runs SET goal = 1").run();',
      'db.prepare("INSERT INTO main.run_nodes (a) VALUES (1)").run();',
      'db.prepare("DELETE FROM active_run_tasks AS a WHERE 1").run();',
      'db.prepare("INSERT INTO run_dispatch_gate_history (run_id) VALUES (1)").run();',
      'db.prepare("UPDATE active_run_attempts SET node_id = 1").run();',
      'db.prepare("INSERT INTO run_controls (control_id) VALUES (1)").run();',
      'db.prepare("INSERT OR IGNORE INTO run_state_history (a) VALUES (1)").run();',
      'db.exec("DROP TABLE runs");',
    ]) {
      expect(foreignWrites(source).length, source).toBeGreaterThan(0);
    }
    expect(foreignWrites('db.prepare("SELECT * FROM runs").all(); db.prepare("UPDATE tasks SET a = 1").run();')).toEqual([]);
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
  "cancelRunInputSchema",
  "pauseRunInputSchema",
  "resumeRunInputSchema",
  "stopRunInputSchema",
  "retryNodeInputSchema",
  "instructNodeInputSchema",
  "listWorkflowsQuerySchema",
  "listRunsQuerySchema",
  "listRunControlsQuerySchema",
]);

describe("MOD-07 source scan", () => {
  it("sees the whole module", () => {
    expect(orchestrationFiles.length).toBeGreaterThan(12);
    for (const file of orchestrationFiles) expect(fs.existsSync(file), file).toBe(true);
  });

  it("imports only what its layer's allowlist names: no shell, filesystem, process, timer, container, HTTP layer or other module's use case", () => {
    for (const file of orchestrationFiles) {
      expect(importViolations(read(file), layerOf(rel(file))), rel(file)).toEqual([]);
    }
  });

  it("every layer of the module is covered by a policy and the policies name files that exist", () => {
    expect(new Set(orchestrationFiles.map((file) => layerOf(rel(file))))).toEqual(new Set(["domain", "application", "http", "repository"]));
    for (const policy of Object.values(POLICIES)) {
      for (const target of [...policy.targets, ...policy.typeOnlyTargets]) {
        expect(fs.existsSync(path.join(ROOT, `${target}.ts`)), target).toBe(true);
      }
      for (const prefix of policy.prefixes) expect(fs.existsSync(path.join(ROOT, prefix)), prefix).toBe(true);
    }
  });

  it("names no way to start a session, dispatch, decide a permission, move a task, schedule anything or reach the host by a computed name", () => {
    for (const file of orchestrationFiles) {
      const found = identifierViolations(read(file)).filter((name) => file !== SCHEDULER_FILE || !SCHEDULER_TIMERS.test(name));
      expect(found, rel(file)).toEqual([]);
    }
  });

  it("only the scheduler file owns timers (a sweep and a deferred wake-up), and nothing else of the module schedules", () => {
    const timers = orchestrationFiles.filter((file) => namesAny(read(file), SCHEDULER_TIMERS).length > 0).map(rel);
    expect(timers).toEqual(["src/server/application/orchestration/scheduler.ts"]);
    expect(namesAny(read(SCHEDULER_FILE), /^(setTimeout|queueMicrotask|nextTick)$/)).toEqual([]);
    expect(namesAny(read(SCHEDULER_FILE), /^unref$/).length).toBeGreaterThan(0);
  });

  it("runs SQL only in its repository, which only inserts into its own tables and selects, and uses `prepare` only as a direct call", () => {
    for (const file of orchestrationFiles) expect(sqlViolations(read(file), file === REPOSITORY_FILE), rel(file)).toEqual([]);
  });

  it("no source outside the module writes its tables (migrations define them and are the only exception)", () => {
    const outside = files(SRC).filter((file) => !orchestrationFiles.includes(file) && path.basename(file) !== "migrations.ts");
    expect(outside.length).toBeGreaterThan(50);
    for (const file of outside) expect(foreignWrites(read(file)), rel(file)).toEqual([]);
  });

  it("writes states only through the two repository transition writers: literals in the run commands, plans of the domain elsewhere", () => {
    const writers = files(SRC).filter((file) => namesAny(read(file), STATE_WRITERS).length > 0);
    expect(writers.map(rel).sort()).toEqual([
      "src/server/application/orchestration/runAbandon.ts",
      "src/server/application/orchestration/runCommands.ts",
      "src/server/application/orchestration/runControlCommands.ts",
      "src/server/application/orchestration/runStop.ts",
      "src/server/application/orchestration/schedulerSteps.ts",
      "src/server/infrastructure/sqlite/orchestrationRepository.ts",
    ]);
    const states = writtenStates(read(path.join(SRC, "application/orchestration/runCommands.ts")));
    expect(states.map((state) => `${state.call}:${state.to}`).sort()).toEqual([
      "appendNodeTransition:cancelled",
      "appendNodeTransition:pending",
      "appendRunTransition:cancelled",
      "appendRunTransition:queued",
    ]);
    const stopStates = writtenStates(read(STOP_FILE));
    expect(stopStates.map((state) => `${state.call}:${state.to}`).sort()).toEqual([
      "appendNodeTransition:cancelled",
      "appendRunTransition:cancelled",
      "appendRunTransition:failed",
    ]);
    const abandonStates = writtenStates(read(ABANDON_FILE));
    expect(abandonStates.map((state) => `${state.call}:${state.to}`).sort()).toEqual([
      "appendNodeTransition:cancelled",
      "appendRunTransition:cancelled",
    ]);
    for (const file of [STEPS_FILE, CONTROLS_FILE]) {
      const source = read(file);
      const calls = writtenStates(source);
      expect(calls.length, rel(file)).toBeGreaterThan(0);
      expect(calls.every((call) => call.to === "?"), rel(file)).toBe(true);
      expect(transitionTargets(source).every((target) => target === "step.to"), rel(file)).toBe(true);
      expect(namesAny(source, /^(nodeStepsTo|runStepsTo)$/).length, rel(file)).toBeGreaterThan(0);
    }
    expect(namesAny(read(CONTROLS_FILE), /^appendNodeTransition$/)).toEqual([]);
  });

  it("a run or node is completed only with the proof of the domain: the controls never pass one, the scheduler passes the one the state machine made", () => {
    expect(transitionArgumentCounts(read(CONTROLS_FILE)).every((count) => count === 3)).toBe(true);
    expect(transitionArgumentCounts(read(STEPS_FILE)).every((count) => count === 4)).toBe(true);
    expect([...new Set(namesAny(read(STEPS_FILE), /^(verifyNodeCompletion|verifyCompletion)$/))].sort()).toEqual(["verifyCompletion", "verifyNodeCompletion"]);
  });

  it("names the state `completed` nowhere in the code that writes, however the word is built, except the scheduler steps that hold the proof", () => {
    for (const file of files(path.join(SRC, "application/orchestration")).concat(path.join(SRC, "http/orchestration.ts"))) {
      if (file === STEPS_FILE) continue;
      expect(completedUses(read(file)), rel(file)).toEqual([]);
    }
  });

  it("the proof of completion is made by the domain state machine, and asked for by the scheduler steps and nothing else", () => {
    const makers = files(SRC).filter((file) => namesAny(read(file), /^(verifyCompletion|verifyNodeCompletion)$/).length > 0);
    expect(makers.map(rel).sort()).toEqual(["src/server/application/orchestration/schedulerSteps.ts", "src/server/domain/orchestration/stateMachine.ts"]);
  });

  it("only the domain state machine defines transitions, and only the repository applies them; no entry leaves a terminal state", () => {
    const machine = read(path.join(SRC, "domain/orchestration/stateMachine.ts"));
    expect(namesAny(machine, /^(RUN_TRANSITIONS|NODE_TRANSITIONS)$/).length).toBeGreaterThan(0);
    for (const file of orchestrationFiles) {
      if (file.endsWith("stateMachine.ts")) continue;
      const pattern =
        file === REPOSITORY_FILE
          ? /^(RUN_TRANSITIONS|NODE_TRANSITIONS|isAllowedRunTransition|isAllowedNodeTransition)$/
          : /^(RUN_TRANSITIONS|NODE_TRANSITIONS|isAllowedRunTransition|isAllowedNodeTransition|checkRunTransition|checkNodeTransition)$/;
      expect(namesAny(read(file), pattern), rel(file)).toEqual([]);
    }
    expect(namesAny(read(REPOSITORY_FILE), /^checkRunTransition$/).length).toBeGreaterThan(0);
    expect(namesAny(read(REPOSITORY_FILE), /^checkNodeTransition$/).length).toBeGreaterThan(0);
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

  it("no HTTP file reaches the scheduler, the dispatch port or the claim: dispatch has no route and no command", () => {
    const http = files(path.join(SRC, "http"));
    expect(http.length).toBeGreaterThan(5);
    for (const file of http) {
      expect(namedUses(read(file), /^(runSchedulerStep|RunScheduler|startForRun|createRunDispatch|SessionDispatchPort|insertAttempt|appendAttemptTransition|appendGateChange)$/), rel(file)).toEqual([]);
    }
    const commands = files(path.join(SRC, "application/orchestration"));
    for (const file of commands) {
      if (file === STEPS_FILE || file === PORTS_FILE) continue;
      expect(namedUses(read(file), /^(startForRun|insertAttempt)$/), rel(file)).toEqual([]);
      // Ending an attempt other than by its session's evidence is the abandonment's alone (cancelled, reason abandoned_unverified).
      if (file !== ABANDON_FILE) expect(namedUses(read(file), /^appendAttemptTransition$/), rel(file)).toEqual([]);
    }
  });

  it("the abandonment and the startup recovery have one owner each, and the browser reaches neither except through the one command", () => {
    const callers = (name: RegExp): string[] => files(SRC).filter((file) => namedUses(read(file), name).length > 0).map(rel).sort();
    expect(callers(/^insertAbandonment$/)).toEqual(["src/server/application/orchestration/runAbandon.ts", "src/server/infrastructure/sqlite/orchestrationRepository.ts"]);
    expect(callers(/^abandonRun$/)).toEqual(["src/server/application/orchestration/runAbandon.ts"]);
    expect(callers(/^recoverOnStart$/)).toEqual(["src/server/application/orchestration/module.ts", "src/server/application/orchestration/recovery.ts"]);
    for (const file of files(path.join(SRC, "http"))) {
      expect(namedUses(read(file), /^(abandonRun|insertAbandonment|findAbandonment|recoverOnStart|createRunAbandonCommand)$/), rel(file)).toEqual([]);
    }
    for (const file of files(path.join(SRC, "application/sessions"))) {
      expect(namedUses(read(file), /^(abandonRun|insertAbandonment|recoverOnStart|ABANDONED_UNVERIFIED_REASON)$/), rel(file)).toEqual([]);
    }
    // The recovery pass never dispatches: its steps run with the hold that closes the dispatch, and it names no dispatch writer.
    expect(textsOf(parse(read(RECOVERY_FILE)))).toContain("recovery");
    expect(namedUses(read(RECOVERY_FILE), /^(startForRun|insertAttempt|appendAttemptTransition|appendRunTransition|appendNodeTransition|insertRetryAuthorization)$/)).toEqual([]);
  });

  it("the ownership scan sees a name built by concatenation, which an identifier scan would miss", () => {
    const evasive = 'import * as repo from "../../infrastructure/sqlite/orchestrationRepository.js"; export const f = (db: unknown) => repo["insert" + "Abandonment"](db, {});';
    expect(namesAny(evasive, /^insertAbandonment$/)).toEqual([]);
    expect(namedUses(evasive, /^insertAbandonment$/)).toEqual(["insertAbandonment"]);
  });

  it("the sessions module is the only implementer of the dispatch port and calls nothing of the scheduler", () => {
    const implementers = files(SRC).filter((file) => namesAny(read(file), /^createRunDispatch$/).length > 0).map(rel).sort();
    expect(implementers).toEqual(["src/server/application/sessions/runDispatch.ts", "src/server/bootstrap/container.ts"]);
    expect(namesAny(read(path.join(SRC, "application/sessions/runDispatch.ts")), /^(RunScheduler|runSchedulerStep|createOrchestrationModule)$/)).toEqual([]);
  });

  it("the sessions module is the only implementer of the stop and instruction ports; HTTP reaches neither, nor the stopper, nor the records they write", () => {
    const stoppers = files(SRC).filter((file) => namesAny(read(file), /^createRunSessionStop$/).length > 0).map(rel).sort();
    expect(stoppers).toEqual(["src/server/application/sessions/runStop.ts", "src/server/bootstrap/container.ts"]);
    const instructors = files(SRC).filter((file) => namesAny(read(file), /^createRunSessionInstruction$/).length > 0).map(rel).sort();
    expect(instructors).toEqual(["src/server/application/sessions/runInstruction.ts", "src/server/bootstrap/container.ts"]);
    for (const file of ["runStop.ts", "runInstruction.ts"]) {
      expect(namesAny(read(path.join(SRC, "application/sessions", file)), /^(RunScheduler|runSchedulerStep|createOrchestrationModule|RunStopper|insertInstruction|appendRunTransition|appendNodeTransition)$/), file).toEqual([]);
    }
    for (const file of files(path.join(SRC, "http"))) {
      expect(namesAny(read(file), /^(SessionStopPort|SessionInstructionPort|RunStopper|createRunSessionStop|createRunSessionInstruction|insertInstruction|insertRetryAuthorization)$/), rel(file)).toEqual([]);
    }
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
      "pauseRunInputSchema",
      "resumeRunInputSchema",
  "stopRunInputSchema",
  "retryNodeInputSchema",
  "instructNodeInputSchema",
    ]) {
      const names = inputFieldNames(contract, [schema]);
      expect(names.length, schema).toBeGreaterThan(0);
      expect(names.filter((name) => !(TARGETS_A_RUN.has(schema) && name === "runId") && BROWSER_FORBIDDEN_FIELD.test(name)), schema).toEqual([]);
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

describe("derived read fields are never stored", () => {
  it("the schema has no column for what a node waits on: it is computed from the predecessors on every read", () => {
    const migrations = read(path.join(SRC, "infrastructure/sqlite/migrations.ts"));
    expect(migrations).not.toMatch(/waiting_on|waitingOn/i);
    expect(read(path.join(SRC, "infrastructure/sqlite/orchestrationRepository.ts"))).not.toMatch(/waiting_on|waitingOn/i);
  });
});
