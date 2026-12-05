import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  undecidedApprovalGate,
  type ApprovalDecision,
  type ApprovalGate,
  type ApprovalRequest,
} from "../../../src/server/application/projects/ports.js";
import { createDefaultProjectDeps } from "../../../src/server/application/projects/defaults.js";
import { createWorkspaceInspector } from "../../../src/server/infrastructure/filesystem/workspaceInspector.js";
import { createPathPolicy } from "../../../src/server/domain/projects/pathPolicy.js";
import type { WorkspaceAction } from "../../../src/shared/contracts/index.js";
import {
  createFakeWin32Fs,
  isPosixRoot,
  isWindows,
  linkDirectory,
  makeTempDir,
  symlinksSupported,
  type TempDir,
} from "../../helpers/fsKit.js";
import { setupProjectModule, type ProjectModule } from "../../helpers/projectKit.js";

class SpyGate implements ApprovalGate {
  readonly requests: ApprovalRequest[] = [];
  constructor(private decision: ApprovalDecision) {}
  set(decision: ApprovalDecision): void {
    this.decision = decision;
  }
  evaluate(request: ApprovalRequest): ApprovalDecision {
    this.requests.push(request);
    return this.decision;
  }
}

let tmp: TempDir;
let ws: string;
let outside: string;
let gate: SpyGate;
let mod: ProjectModule;
let projectId: string;

beforeEach(() => {
  tmp = makeTempDir();
  ws = path.join(tmp.root, "ws");
  outside = path.join(tmp.root, "outside");
  fs.mkdirSync(path.join(ws, "src"), { recursive: true });
  fs.writeFileSync(path.join(ws, "src", "a.txt"), "a");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "s");
  gate = new SpyGate({ status: "none" });
  mod = setupProjectModule({ ...createDefaultProjectDeps(), approvalGate: gate });
  projectId = mod.create(ws).project.projectId;
});

afterEach(() => {
  mod.close();
  if (fs.existsSync(ws)) fs.chmodSync(ws, 0o755);
  tmp.cleanup();
});

/** Joins WITHOUT lexical normalization: ".." must reach the guard as typed. */
const raw = (...parts: string[]): string => parts.join(path.sep);

const check = (requestedPath: string, action: WorkspaceAction = "read") =>
  mod.guard.checkWorkspaceAccess({ projectId, requestedPath, action });

describe("checkWorkspaceAccess: in-scope paths", () => {
  it("allows a normal read inside the workspace (relative and absolute) with verified evidence", () => {
    for (const requested of [path.join("src", "a.txt"), path.join(ws, "src", "a.txt")]) {
      const result = check(requested);
      expect(result).toMatchObject({ decision: "allow", reason: "in_scope", code: null });
      expect(result.check).toMatchObject({ insideWorkspace: true, accessibility: "available", symlink: "none" });
      expect(result.check.evidence[0]).toMatchObject({ source: "filesystem.inspection", status: "verified" });
    }
  });

  it("allows write and create of a not-yet-existing file in an existing directory", () => {
    expect(check(path.join("src", "new.txt"), "create").decision).toBe("allow");
    expect(check(path.join("src", "new.txt"), "write").decision).toBe("allow");
    expect(fs.existsSync(path.join(ws, "src", "new.txt"))).toBe(false);
  });

  it("blocks a read of a missing file as target_missing (invalid), not allow", () => {
    expect(check(path.join("src", "nope.txt"))).toMatchObject({ decision: "blocked", reason: "target_missing", code: "PROJECT_WORKSPACE_INVALID" });
  });

  it("the workspace root itself is inside the workspace", () => {
    expect(check(".").decision).toBe("allow");
    expect(check(ws).decision).toBe("allow");
  });
});

describe("checkWorkspaceAccess: scope escapes", () => {
  it("'..' that leaves the root needs approval (outside_granted_scope)", () => {
    const result = check(raw("..", "outside", "secret.txt"));
    expect(result).toMatchObject({ decision: "approval_required", reason: "approval_not_decided", code: "PROJECT_OUTSIDE_SCOPE" });
    expect(result.check).toMatchObject({ insideWorkspace: false, accessibility: "outside_granted_scope" });
  });

  it("'..' that stays inside is normal", () => {
    expect(check(raw("src", "..", "src", "a.txt")).decision).toBe("allow");
  });

  it("an absolute path outside the root needs approval", () => {
    expect(check(path.join(outside, "secret.txt"))).toMatchObject({ decision: "approval_required", code: "PROJECT_OUTSIDE_SCOPE" });
  });

  it("a sibling that merely shares the root prefix is outside", () => {
    const sibling = `${ws}-evil`;
    fs.mkdirSync(sibling);
    expect(check(sibling).decision).toBe("approval_required");
  });

  it("a missing path outside the root is still just outside scope (existence not disclosed)", () => {
    expect(check(path.join(outside, "ghost.txt")).decision).toBe("approval_required");
  });

  it("'..' below a nonexistent directory is scope-unverified: blocked, uniform outside_scope", () => {
    const result = check(raw("ghost", "..", "..", "outside", "secret.txt"), "create");
    expect(result).toMatchObject({
      decision: "blocked",
      reason: "outside_scope",
      code: "PROJECT_OUTSIDE_SCOPE",
      check: { accessibility: "outside_granted_scope", insideWorkspace: false },
    });
    expect(result.check.canonicalPath).toBeUndefined();
  });

  it.skipIf(!symlinksSupported)("a link inside the root that points inside is in scope with verified canonical evidence", () => {
    linkDirectory(path.join(ws, "src"), path.join(ws, "alias"));
    const result = check(path.join("alias", "a.txt"));
    expect(result).toMatchObject({ decision: "allow" });
    expect(result.check.symlink).toBe("resolved");
    expect(createPathPolicy().equal(result.check.canonicalPath ?? "", path.join(ws, "src", "a.txt"))).toBe(true);
  });

  it.skipIf(!symlinksSupported)("a link that points outside is outside_granted_scope and needs approval", () => {
    linkDirectory(outside, path.join(ws, "escape"));
    const result = check(path.join("escape", "secret.txt"));
    expect(result.decision).toBe("approval_required");
    expect(result.check).toMatchObject({ accessibility: "outside_granted_scope", symlink: "blocked", insideWorkspace: false });
    expect(result.check.canonicalPath).toBeUndefined();
    expect(createPathPolicy().equal(gate.requests[0]?.canonicalTarget ?? "", path.join(outside, "secret.txt"))).toBe(true);
  });

  it.skipIf(!symlinksSupported || isWindows)("a broken link is never available: blocked with the uniform outside_scope answer", () => {
    fs.symlinkSync(path.join(tmp.root, "nowhere"), path.join(ws, "dangling"));
    const result = check("dangling");
    expect(result).toMatchObject({ decision: "blocked", reason: "outside_scope", code: "PROJECT_OUTSIDE_SCOPE" });
    expect(result.check).toMatchObject({ accessibility: "outside_granted_scope", symlink: "unknown", insideWorkspace: false });
    expect(result.check.canonicalPath).toBeUndefined();
    expect(result.check.evidence[0]?.status).toBe("unknown");
    for (const action of ["read", "write", "create", "destructive"] as const) {
      expect(check("dangling", action).decision).toBe("blocked");
    }
  });

  it.skipIf(!symlinksSupported || isWindows)("a symlink loop is blocked", () => {
    fs.symlinkSync(path.join(ws, "b"), path.join(ws, "a"));
    fs.symlinkSync(path.join(ws, "a"), path.join(ws, "b"));
    expect(check("a").decision).toBe("blocked");
  });
});

describe("checkWorkspaceAccess: no information about what lies outside the scope", () => {
  const shape = (requestedPath: string) => {
    const { check: c, ...verdict } = mod.guard.checkWorkspaceAccess({ projectId, requestedPath, action: "read" });
    return { verdict, accessibility: c.accessibility, symlink: c.symlink, inside: c.insideWorkspace, canonical: c.canonicalPath };
  };

  it("an outside target that exists and one that does not look the same and never reveal a canonical path", () => {
    const exists = shape(path.join(outside, "secret.txt"));
    const ghost = shape(path.join(outside, "ghost.txt"));
    expect(exists).toEqual(ghost);
    expect(exists.canonical).toBeUndefined();
    expect(exists.verdict.decision).toBe("approval_required");
  });

  it("an in-scope target does carry its canonical path", () => {
    const result = check(path.join("src", "a.txt"));
    expect(createPathPolicy().equal(result.check.canonicalPath ?? "", path.join(ws, "src", "a.txt"))).toBe(true);
  });

  it.skipIf(!symlinksSupported || isWindows)("dangling, looping and unreadable-parent targets are indistinguishable", () => {
    fs.symlinkSync(path.join(tmp.root, "nowhere"), path.join(ws, "dangling"));
    fs.symlinkSync(path.join(ws, "b"), path.join(ws, "a"));
    fs.symlinkSync(path.join(ws, "a"), path.join(ws, "b"));
    const answers = [shape("dangling"), shape("a"), shape(raw("ghost", "..", "x"))];
    if (!isPosixRoot) {
      fs.mkdirSync(path.join(ws, "locked"));
      fs.chmodSync(path.join(ws, "locked"), 0o000);
      answers.push(shape(raw("locked", "x")));
    }
    try {
      for (const answer of answers) expect(answer).toEqual(answers[0]);
      expect(answers[0]?.canonical).toBeUndefined();
    } finally {
      if (!isPosixRoot) fs.chmodSync(path.join(ws, "locked"), 0o755);
    }
  });
});

describe("checkWorkspaceAccess: unrecognised actions never fall through to allow", () => {
  it("blocks any action outside the schema, for any path and even with an approving gate", () => {
    gate.set({ status: "approved", approvalId: "a1" });
    for (const action of ["delete", "exec", "READ", "", "read ", "__proto__"]) {
      for (const requestedPath of ["src", path.join("src", "a.txt"), path.join(outside, "secret.txt")]) {
        const result = mod.guard.checkWorkspaceAccess({ projectId, requestedPath, action: action as WorkspaceAction });
        expect(result).toMatchObject({ decision: "blocked", reason: "action_unsupported" });
      }
    }
    expect(mod.guard.checkWorkspaceAccess({ projectId, requestedPath: "src", action: undefined as never }).decision).toBe("blocked");
    expect(gate.requests).toHaveLength(0);
  });
});

describe("checkWorkspaceAccess: the application data directory is always off limits", () => {
  let dataDir: string;
  let guarded: ProjectModule;
  let guardedId: string;

  beforeEach(() => {
    dataDir = path.join(tmp.root, "appdata");
    fs.mkdirSync(path.join(dataDir, "nested"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "agent-os.db"), "x");
    guarded = setupProjectModule({ ...createDefaultProjectDeps(), approvalGate: gate, protectedPaths: { dataDir } });
    guardedId = guarded.create(ws).project.projectId;
  });

  afterEach(() => {
    guarded.close();
  });

  it("blocks targets in the data directory even for an approved outside access", () => {
    gate.set({ status: "approved", approvalId: "a1" });
    for (const requested of [dataDir, path.join(dataDir, "agent-os.db"), path.join(dataDir, "nested", "new.txt"), path.join(dataDir, "ghost")]) {
      for (const action of ["read", "write", "create", "destructive", "outside_workspace"] as const) {
        const result = guarded.guard.checkWorkspaceAccess({ projectId: guardedId, requestedPath: requested, action });
        expect(result).toMatchObject({ decision: "blocked", reason: "target_forbidden", code: "PROJECT_WORKSPACE_FORBIDDEN" });
        expect(result.check.canonicalPath).toBeUndefined();
      }
    }
    expect(gate.requests).toHaveLength(0);
  });

  it("a sibling that merely shares the data directory prefix is not forbidden", () => {
    const sibling = `${dataDir}-other`;
    fs.mkdirSync(sibling);
    expect(guarded.guard.checkWorkspaceAccess({ projectId: guardedId, requestedPath: sibling, action: "read" }).reason).not.toBe("target_forbidden");
  });

  it.skipIf(!symlinksSupported)("a link inside the workspace that leads into the data directory is blocked", () => {
    linkDirectory(dataDir, path.join(ws, "sneaky"));
    const result = guarded.guard.checkWorkspaceAccess({ projectId: guardedId, requestedPath: path.join("sneaky", "agent-os.db"), action: "read" });
    expect(result).toMatchObject({ decision: "blocked", reason: "target_forbidden" });
  });
});

describe("checkWorkspaceAccess: destructive actions and MOD-09", () => {
  it("destructive inside the workspace needs approval and changes nothing", () => {
    const target = path.join(ws, "src", "a.txt");
    const before = fs.readFileSync(target, "utf8");
    const result = check(path.join("src", "a.txt"), "destructive");
    expect(result).toMatchObject({ decision: "approval_required", code: "PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED" });
    expect(fs.readFileSync(target, "utf8")).toBe(before);
    expect(fs.readdirSync(path.join(ws, "src"))).toEqual(["a.txt"]);
  });

  it("outside_workspace action needs approval even for an inside target", () => {
    expect(check("src", "outside_workspace").decision).toBe("approval_required");
  });

  it("asks the gate with the canonical target, action, scope and run (never for allow/blocked)", () => {
    check(path.join("src", "a.txt"));
    check(path.join("src", "nope.txt"));
    expect(gate.requests).toHaveLength(0);
    mod.guard.checkWorkspaceAccess({ projectId, requestedPath: "src", action: "destructive", runId: "run-1", agentId: "agent-1" });
    expect(gate.requests).toHaveLength(1);
    expect(gate.requests[0]).toMatchObject({
      projectId,
      action: "destructive",
      runId: "run-1",
      agentId: "agent-1",
      cause: "destructive_action",
    });
    expect(createPathPolicy().equal(gate.requests[0]?.canonicalTarget ?? "", path.join(ws, "src"))).toBe(true);
  });

  it("only an approved decision turns approval_required into allow; denied blocks; pending waits", () => {
    gate.set({ status: "approved", approvalId: "a1" });
    expect(check("src", "destructive")).toMatchObject({ decision: "allow", reason: "approved" });
    gate.set({ status: "denied", approvalId: "a2" });
    expect(check("src", "destructive")).toMatchObject({ decision: "blocked", reason: "approval_denied" });
    gate.set({ status: "pending", approvalId: "a3" });
    expect(check("src", "destructive")).toMatchObject({ decision: "approval_required", reason: "approval_pending" });
    gate.set({ status: "none" });
    expect(check("src", "destructive")).toMatchObject({ decision: "approval_required", reason: "approval_not_decided" });
  });

  it("an approval can never rescue an unknown, invalid or inaccessible target", () => {
    gate.set({ status: "approved", approvalId: "a1" });
    expect(check(path.join("src", "nope.txt"), "destructive").decision).toBe("blocked");
    expect(check(raw("ghost", "..", "x"), "destructive").decision).toBe("blocked");
    expect(gate.requests).toHaveLength(0);
  });

  it("the default gate never decides", () => {
    expect(undecidedApprovalGate.evaluate({ projectId, action: "destructive", canonicalTarget: ws, workspaceRoot: ws, grantId: "g", cause: "destructive_action" })).toEqual({ status: "none" });
    const standalone = setupProjectModule();
    try {
      const id = standalone.create(ws).project.projectId;
      const result = standalone.guard.checkWorkspaceAccess({ projectId: id, requestedPath: "src", action: "destructive" });
      expect(result.decision).toBe("approval_required");
    } finally {
      standalone.close();
    }
  });
});

describe("checkWorkspaceAccess: project and workspace state", () => {
  it("unknown project -> blocked", () => {
    const result = mod.guard.checkWorkspaceAccess({ projectId: "11111111-1111-4111-8111-111111111111", requestedPath: "a", action: "read" });
    expect(result).toMatchObject({ decision: "blocked", reason: "project_not_found", code: "PROJECT_NOT_FOUND" });
  });

  it("archived project -> blocked", () => {
    mod.run("project.archive", { projectId });
    expect(check("src")).toMatchObject({ decision: "blocked", reason: "project_archived", code: "PROJECT_ARCHIVED" });
  });

  it("draft project (workspace was missing at creation) -> blocked until validated", () => {
    const missing = path.join(tmp.root, "later");
    const draft = mod.create(missing).project;
    expect(draft.lifecycle).toBe("draft");
    fs.mkdirSync(missing);
    const result = mod.guard.checkWorkspaceAccess({ projectId: draft.projectId, requestedPath: ".", action: "read" });
    expect(result).toMatchObject({ decision: "blocked", reason: "grant_not_granted" });
    mod.run("workspace.validate", { projectId: draft.projectId });
    expect(mod.guard.checkWorkspaceAccess({ projectId: draft.projectId, requestedPath: ".", action: "read" }).decision).toBe("allow");
  });

  it("workspace deleted after creation -> every request blocked, evidence recorded as invalid", () => {
    fs.rmSync(ws, { recursive: true, force: true });
    const result = check("src");
    expect(result).toMatchObject({ decision: "blocked", reason: "workspace_not_available", code: "PROJECT_WORKSPACE_INVALID" });
    expect(result.check.accessibility).toBe("invalid");
  });

  it.skipIf(!symlinksSupported)("a workspace link retargeted after the grant is blocked as PATH_CHANGED (scope is not silently moved)", () => {
    const realA = path.join(tmp.root, "realA");
    const realB = path.join(tmp.root, "realB");
    fs.mkdirSync(realA);
    fs.mkdirSync(realB);
    const link = path.join(tmp.root, "wslink");
    linkDirectory(realA, link);
    const linked = mod.create(link).project.projectId;
    expect(mod.guard.checkWorkspaceAccess({ projectId: linked, requestedPath: ".", action: "read" }).decision).toBe("allow");
    fs.rmSync(link, { recursive: true, force: true });
    linkDirectory(realB, link);
    const result = mod.guard.checkWorkspaceAccess({ projectId: linked, requestedPath: ".", action: "read" });
    expect(result).toMatchObject({ decision: "blocked", code: "PROJECT_PATH_CHANGED" });
    expect(result.check.accessibility).toBe("outside_granted_scope");
  });

  it.skipIf(isWindows || isPosixRoot)("an unreadable directory inside the workspace is inaccessible and blocked", () => {
    const locked = path.join(ws, "locked");
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      const result = check("locked");
      expect(result).toMatchObject({ decision: "blocked", code: "PROJECT_WORKSPACE_INACCESSIBLE" });
      expect(result.check.accessibility).toBe("inaccessible");
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it.skipIf(isWindows || isPosixRoot)("an unreadable workspace root is inaccessible and blocks everything", () => {
    fs.chmodSync(ws, 0o000);
    expect(check("src")).toMatchObject({ decision: "blocked", reason: "workspace_not_available", code: "PROJECT_WORKSPACE_INACCESSIBLE" });
  });

  it("malformed requests are blocked", () => {
    expect(check("a\u0000b")).toMatchObject({ decision: "blocked", reason: "path_malformed" });
    expect(check("")).toMatchObject({ decision: "blocked", reason: "path_malformed" });
  });
});

describe("checkWorkspaceAccess on win32 rules (pure path.win32 over an in-memory filesystem)", () => {
  let win: ProjectModule;
  let winId: string;

  beforeEach(() => {
    const policy = createPathPolicy("win32");
    const fake = createFakeWin32Fs([
      ["C:\\Work\\Demo\\src\\a.txt", "file"],
      ["C:\\Work\\Demo\\escape", "link", "\\\\?\\D:\\data"],
      ["C:\\Work\\Demo\\inside", "link", "C:\\Work\\Demo\\src"],
      ["D:\\other\\f.txt", "file"],
      ["D:\\data\\secret.txt", "file"],
    ]);
    win = setupProjectModule({ policy, inspector: createWorkspaceInspector(policy, fake), approvalGate: undecidedApprovalGate });
    winId = win.create("C:\\Work\\Demo").project.projectId;
  });

  afterEach(() => {
    win.close();
  });

  const winCheck = (requestedPath: string, action: WorkspaceAction = "read") =>
    win.guard.checkWorkspaceAccess({ projectId: winId, requestedPath, action });

  it("treats case differences and either separator as the same workspace", () => {
    expect(winCheck("c:/WORK/demo/SRC/a.txt").decision).toBe("allow");
    expect(winCheck("src\\a.txt").decision).toBe("allow");
  });

  it("a different drive is outside the workspace", () => {
    expect(winCheck("D:\\other\\f.txt")).toMatchObject({ decision: "approval_required", code: "PROJECT_OUTSIDE_SCOPE" });
  });

  it("UNC, device and extended-length paths are rejected as outside the scope (blocked, no canonicalization)", () => {
    for (const requested of ["\\\\server\\share\\x", "\\\\?\\C:\\Work\\Demo\\src", "\\\\.\\C:\\x", "\\Work\\Demo", "C:src"]) {
      const result = winCheck(requested);
      expect(result).toMatchObject({ decision: "blocked", reason: "path_unsupported", code: "PROJECT_OUTSIDE_SCOPE" });
      expect(result.check).toMatchObject({ accessibility: "outside_granted_scope", insideWorkspace: false });
      expect(result.check.canonicalPath).toBeUndefined();
    }
  });

  it("reserved device names and alternate streams are rejected", () => {
    expect(winCheck("src\\NUL").decision).toBe("blocked");
    expect(winCheck("src\\a.txt:stream").decision).toBe("blocked");
  });

  it("a junction to another drive is outside; an internal junction is inside", () => {
    expect(winCheck("escape\\secret.txt")).toMatchObject({
      decision: "approval_required",
      check: { symlink: "blocked", accessibility: "outside_granted_scope" },
    });
    expect(winCheck("inside\\a.txt")).toMatchObject({ decision: "allow", check: { symlink: "resolved" } });
  });

  it("project creation rejects non-absolute and UNC workspace paths before touching the filesystem", () => {
    const create = win.registry.get("project.create");
    for (const bad of ["relative\\dir", "\\\\server\\share\\ws", "\\\\?\\C:\\ws", "C:ws"]) {
      expect(create?.payloadSchema.safeParse({ name: "x", workspacePath: bad }).success).toBe(false);
    }
    expect(create?.payloadSchema.safeParse({ name: "x", workspacePath: "C:\\ws" }).success).toBe(true);
  });
});
