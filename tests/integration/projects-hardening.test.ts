import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDefaultProjectDeps } from "../../src/server/application/projects/defaults.js";
import { createWorkspaceGuard } from "../../src/server/application/projects/workspaceGuard.js";
import {
  countGrants,
  getLiveGrant,
  getProject,
  searchProjects,
} from "../../src/server/infrastructure/sqlite/projectRepository.js";
import {
  archiveProjectDataSchema,
  updateProjectDataSchema,
  validateWorkspaceDataSchema,
  apiResultSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import { isWindows, linkDirectory, makeTempDir, symlinksSupported, type TempDir } from "../helpers/fsKit.js";
import { setupProjectModule, type ProjectModule } from "../helpers/projectKit.js";

let tmp: TempDir;
let mod: ProjectModule;
let ws: string;

beforeEach(() => {
  tmp = makeTempDir("agent-os-harden-");
  ws = path.join(tmp.root, "ws");
  fs.mkdirSync(ws);
});

afterEach(() => {
  mod?.close();
  tmp.cleanup();
});

const mkdir = (...parts: string[]): string => {
  const dir = path.join(tmp.root, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

function errorCode(result: ApiResult<unknown>): string {
  if (result.ok) throw new Error("expected a failure");
  return result.error.code;
}

function update(projectId: string, fields: Record<string, unknown>) {
  const current = getProject(mod.db, projectId);
  if (current === undefined) throw new Error("no project");
  return mod.run("project.update", { projectId, expectedUpdatedAt: current.updatedAt, ...fields });
}

function updateOk(projectId: string, fields: Record<string, unknown>) {
  const result = apiResultSchema(updateProjectDataSchema).parse(update(projectId, fields));
  if (!result.ok) throw new Error(`update failed: ${result.error.code}`);
  return result.data;
}

function validateOk(projectId: string) {
  const result = apiResultSchema(validateWorkspaceDataSchema).parse(mod.run("workspace.validate", { projectId }));
  if (!result.ok) throw new Error(`validate failed: ${result.error.code}`);
  return result.data;
}

const events = (type?: string) =>
  mod.uow.journal.readAfter(0, 1000).filter((event) => type === undefined || event.eventType === type);

const grantPayloads = () =>
  events("WorkspaceGrantChanged").map((event) => event.payload as Record<string, unknown>);

function protectedModule(): { home: string; dataDir: string } {
  const home = mkdir("home", "ann");
  const dataDir = mkdir("home", "ann", ".share", "agent-os");
  mod = setupProjectModule({ ...createDefaultProjectDeps(), protectedPaths: { dataDir, homedir: home } });
  return { home, dataDir };
}

describe("forbidden workspace locations", () => {
  it("project.create refuses the data directory, its parent and child, the home directory and its parent", () => {
    const { home, dataDir } = protectedModule();
    const child = mkdir("home", "ann", ".share", "agent-os", "sub");
    for (const forbidden of [dataDir, path.dirname(dataDir), child, home, path.dirname(home)]) {
      const result = mod.run("project.create", { name: "x", workspacePath: forbidden });
      expect(errorCode(result)).toBe("PROJECT_WORKSPACE_FORBIDDEN");
    }
    expect(searchProjects(mod.db, { terms: [], limit: 10 })).toHaveLength(0);
    expect(events()).toHaveLength(0);
  });

  it("an ordinary directory below the home directory is fine", () => {
    const { home } = protectedModule();
    const project = mkdir("home", "ann", "work", "demo");
    expect(path.relative(home, project).startsWith("..")).toBe(false);
    expect(mod.create(project).project.accessibility).toBe("available");
  });

  it.skipIf(!symlinksSupported)("a link whose canonical target is the data directory is refused (judged canonically)", () => {
    const { dataDir } = protectedModule();
    const link = path.join(tmp.root, "innocent");
    linkDirectory(dataDir, link);
    expect(errorCode(mod.run("project.create", { name: "x", workspacePath: link }))).toBe("PROJECT_WORKSPACE_FORBIDDEN");
  });

  it.skipIf(isWindows)("system directories are refused (posix list)", () => {
    protectedModule();
    for (const dir of ["/etc", "/usr", "/usr/bin", "/bin", "/sys"]) {
      if (!fs.existsSync(dir)) continue;
      expect(errorCode(mod.run("project.create", { name: "x", workspacePath: dir }))).toBe("PROJECT_WORKSPACE_FORBIDDEN");
    }
  });

  it("project.update to a forbidden location is refused and changes nothing", () => {
    const { dataDir } = protectedModule();
    const project = mod.create(mkdir("home", "ann", "work")).project;
    const grants = countGrants(mod.db, project.projectId);
    const seq = mod.uow.journal.latestSeq();
    expect(errorCode(update(project.projectId, { name: "renamed", workspacePath: dataDir }))).toBe("PROJECT_WORKSPACE_FORBIDDEN");
    expect(getProject(mod.db, project.projectId)).toMatchObject({ name: "Demo", workspacePath: path.join(tmp.root, "home", "ann", "work") });
    expect(countGrants(mod.db, project.projectId)).toBe(grants);
    expect(mod.uow.journal.latestSeq()).toBe(seq);
  });

  it.skipIf(!symlinksSupported)("a root that later resolves into the data directory reads as invalid / forbidden on validate, grant untouched", () => {
    const { dataDir } = protectedModule();
    const first = mkdir("first");
    const link = path.join(tmp.root, "drift");
    linkDirectory(first, link);
    const created = mod.create(link);
    fs.rmSync(link, { recursive: true, force: true });
    linkDirectory(dataDir, link);
    const data = validateOk(created.project.projectId);
    expect(data.inspection).toMatchObject({ code: "PROJECT_WORKSPACE_FORBIDDEN", reason: "forbidden_location" });
    expect(data.inspection.check.canonicalPath).toBeUndefined();
    expect(data.project.accessibility).toBe("invalid");
    expect(data.grant).toMatchObject({ grantId: created.grant.grantId, lifecycle: "granted" });
    expect(mod.guard.checkWorkspaceAccess({ projectId: created.project.projectId, requestedPath: ".", action: "read" }).decision).toBe("blocked");
  });
});

describe("a retargeted symlink never re-issues a grant (PR-007)", () => {
  let dirA: string;
  let dirB: string;
  let link: string;

  const retarget = (to: string): void => {
    fs.rmSync(link, { recursive: true, force: true });
    linkDirectory(to, link);
  };

  beforeEach(() => {
    dirA = mkdir("a");
    dirB = mkdir("b");
    link = path.join(tmp.root, "link");
    if (symlinksSupported) linkDirectory(dirA, link);
    mod = setupProjectModule();
  });

  it.skipIf(!symlinksSupported)("re-submitting the same workspacePath after the link moved keeps the old grant and reports a changed path", () => {
    const created = mod.create(link);
    const grantId = created.grant.grantId;
    retarget(dirB);
    const seq = mod.uow.journal.latestSeq();
    const data = updateOk(created.project.projectId, { workspacePath: link, name: "renamed" });
    expect(data.inspection).toMatchObject({ code: "PROJECT_PATH_CHANGED", reason: "path_changed" });
    expect(data.project).toMatchObject({ name: "renamed", accessibility: "outside_granted_scope" });
    expect(data.grant).toMatchObject({ grantId, lifecycle: "granted" });
    expect(createPathPolicyEqual(data.grant.canonicalWorkspaceRoot, dirA)).toBe(true);
    expect(countGrants(mod.db, created.project.projectId)).toBe(1);
    expect(getLiveGrant(mod.db, created.project.projectId)?.grantId).toBe(grantId);
    expect(events("WorkspaceGrantChanged")).toHaveLength(1);
    expect(mod.uow.journal.latestSeq()).toBeGreaterThan(seq);

    const guard = createWorkspaceGuard({ ...mod.deps, db: mod.db });
    expect(guard.checkWorkspaceAccess({ projectId: created.project.projectId, requestedPath: ".", action: "read" })).toMatchObject({
      decision: "blocked",
      code: "PROJECT_PATH_CHANGED",
    });
  });

  it.skipIf(!symlinksSupported)("only an explicit workspacePath change (the canonical path) issues a new grant, and it is audited", () => {
    const created = mod.create(link);
    retarget(dirB);
    const data = updateOk(created.project.projectId, { workspacePath: dirB });
    expect(data.grant.lifecycle).toBe("granted");
    expect(data.grant.grantId).not.toBe(created.grant.grantId);
    expect(countGrants(mod.db, created.project.projectId)).toBe(2);
    const payloads = grantPayloads();
    expect(payloads).toHaveLength(3);
    expect(payloads[1]).toMatchObject({ change: "revoked", trigger: "update", grantId: created.grant.grantId, previousLifecycle: "granted", newLifecycle: "revoked" });
    expect(createPathPolicyEqual(String(payloads[1]?.["previousRoot"]), dirA)).toBe(true);
    expect(payloads[1]?.["newRoot"]).toBe(payloads[1]?.["previousRoot"]);
    expect(payloads[2]).toMatchObject({ change: "created", trigger: "update", grantId: data.grant.grantId, previousLifecycle: "revoked", newLifecycle: "granted" });
    expect(createPathPolicyEqual(String(payloads[2]?.["previousRoot"]), dirA)).toBe(true);
    expect(createPathPolicyEqual(String(payloads[2]?.["newRoot"]), dirB)).toBe(true);
  });

  it.skipIf(!symlinksSupported)("workspace.validate on a retargeted link neither re-grants nor revokes", () => {
    const created = mod.create(link);
    retarget(dirB);
    const data = validateOk(created.project.projectId);
    expect(data.inspection.code).toBe("PROJECT_PATH_CHANGED");
    expect(data.grant).toMatchObject({ grantId: created.grant.grantId, lifecycle: "granted" });
    expect(countGrants(mod.db, created.project.projectId)).toBe(1);
  });

  it("an unchanged workspacePath on an intact workspace refreshes the grant without a new one", () => {
    const created = mod.create(dirA);
    const data = updateOk(created.project.projectId, { workspacePath: dirA });
    expect(data.grant.grantId).toBe(created.grant.grantId);
    expect(countGrants(mod.db, created.project.projectId)).toBe(1);
    expect(events("WorkspaceGrantChanged")).toHaveLength(1);
  });
});

describe("pending grants are promoted only for the exact path recorded at creation (item 7)", () => {
  it("a missing path that appears as the same canonical path is promoted, audited as promoted", () => {
    mod = setupProjectModule();
    const later = path.join(tmp.root, "later");
    const created = mod.create(later);
    expect(created.grant.lifecycle).toBe("pending");
    fs.mkdirSync(later);
    const data = validateOk(created.project.projectId);
    expect(data.grant).toMatchObject({ grantId: created.grant.grantId, lifecycle: "granted" });
    expect(data.project).toMatchObject({ lifecycle: "active", accessibility: "available" });
    const payloads = grantPayloads();
    expect(payloads.map((p) => p["change"])).toEqual(["created", "promoted"]);
    expect(payloads[1]).toMatchObject({ trigger: "validate", previousLifecycle: "pending", newLifecycle: "granted" });
  });

  it.skipIf(!symlinksSupported)("if a symlink changes where the pending path lands, it stays pending until the user confirms via project.update", () => {
    mod = setupProjectModule();
    const elsewhere = mkdir("elsewhere");
    const later = path.join(tmp.root, "later");
    const created = mod.create(later);
    linkDirectory(elsewhere, later);
    const data = validateOk(created.project.projectId);
    expect(data.inspection).toMatchObject({ code: "PROJECT_PATH_CHANGED", reason: "path_changed" });
    expect(data.grant).toMatchObject({ grantId: created.grant.grantId, lifecycle: "pending" });
    expect(data.project).toMatchObject({ lifecycle: "draft", accessibility: "outside_granted_scope" });
    expect(getLiveGrant(mod.db, created.project.projectId)?.lifecycle).toBe("pending");

    const confirmed = updateOk(created.project.projectId, { workspacePath: elsewhere });
    expect(confirmed.grant.lifecycle).toBe("granted");
    expect(confirmed.project).toMatchObject({ lifecycle: "active", accessibility: "available" });
  });
});

describe("grant audit events (item 3) and archive (item 8)", () => {
  it("create writes a created event with the canonical root, and nothing about name or metadata", () => {
    mod = setupProjectModule();
    const created = mod.create(ws, { name: "Secret name", metadata: { note: "private-note" } });
    const [payload] = grantPayloads();
    expect(payload).toMatchObject({
      change: "created",
      trigger: "create",
      grantId: created.grant.grantId,
      previousLifecycle: null,
      newLifecycle: "granted",
      previousRoot: null,
    });
    expect(createPathPolicyEqual(String(payload?.["newRoot"]), ws)).toBe(true);
    const serialized = JSON.stringify(events("WorkspaceGrantChanged"));
    expect(serialized).not.toContain("Secret name");
    expect(serialized).not.toContain("private-note");
    for (const event of events().filter((e) => e.eventType !== "WorkspaceGrantChanged")) {
      expect(JSON.stringify(event)).not.toContain(ws);
    }
  });

  it("the grant event is committed in the same transaction as the state it describes (rollback leaves neither)", () => {
    mod = setupProjectModule();
    mod.db.exec("CREATE TRIGGER boom BEFORE INSERT ON events WHEN NEW.event_type = 'WorkspaceGrantChanged' BEGIN SELECT RAISE(ABORT, 'boom'); END;");
    expect(() => mod.run("project.create", { name: "x", workspacePath: ws })).toThrow();
    expect(searchProjects(mod.db, { terms: [], limit: 10 })).toHaveLength(0);
    expect(events()).toHaveLength(0);
  });

  it("archive revokes the live grant, audits it, and the guard blocks afterwards", () => {
    mod = setupProjectModule();
    const created = mod.create(ws);
    const result = apiResultSchema(archiveProjectDataSchema).parse(mod.run("project.archive", { projectId: created.project.projectId }));
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.grant).toMatchObject({ grantId: created.grant.grantId, lifecycle: "revoked" });
    expect(getLiveGrant(mod.db, created.project.projectId)).toBeUndefined();
    expect(countGrants(mod.db, created.project.projectId)).toBe(1);
    expect(grantPayloads().at(-1)).toMatchObject({ change: "revoked", trigger: "archive", previousLifecycle: "granted", newLifecycle: "revoked" });
    expect(createPathPolicyEqual(String(grantPayloads().at(-1)?.["previousRoot"]), ws)).toBe(true);
    expect(events().map((e) => e.eventType)).toEqual(["ProjectCreated", "WorkspaceGrantChanged", "ProjectArchived", "WorkspaceGrantChanged"]);
    expect(mod.guard.checkWorkspaceAccess({ projectId: created.project.projectId, requestedPath: ".", action: "read" })).toMatchObject({
      decision: "blocked",
      reason: "project_archived",
    });
  });

  it("archiving a project whose grant is only pending revokes that pending grant too", () => {
    mod = setupProjectModule();
    const created = mod.create(path.join(tmp.root, "never"));
    expect(created.grant.lifecycle).toBe("pending");
    mod.run("project.archive", { projectId: created.project.projectId });
    expect(getLiveGrant(mod.db, created.project.projectId)).toBeUndefined();
    expect(grantPayloads().at(-1)).toMatchObject({ change: "revoked", previousLifecycle: "pending" });
  });
});

describe("project search tolerates an unreadable row (item 9)", () => {
  it("skips a corrupt row, reports its id only, and returns the valid ones", () => {
    mod = setupProjectModule();
    const good = mod.create(ws, { name: "Good" }).project;
    const otherDir = mkdir("other");
    const bad = mod.create(otherDir, { name: "Bad" }).project;
    mod.db.prepare("UPDATE projects SET metadata_json = ? WHERE project_id = ?").run("{not json", bad.projectId);
    const skipped: string[] = [];
    const found = searchProjects(mod.db, { terms: [], limit: 10, onUnreadableRow: (id) => skipped.push(id) });
    expect(found.map((p) => p.projectId)).toEqual([good.projectId]);
    expect(skipped).toEqual([bad.projectId]);
  });

  it("a row that parses as JSON but breaks the schema is skipped as well, and no callback is required", () => {
    mod = setupProjectModule();
    const good = mod.create(ws, { name: "Good" }).project;
    const bad = mod.create(mkdir("other"), { name: "Bad" }).project;
    mod.db.prepare("UPDATE projects SET accessibility_evidence_json = '[{\"nope\":1}]' WHERE project_id = ?").run(bad.projectId);
    expect(searchProjects(mod.db, { terms: [], limit: 10 }).map((p) => p.projectId)).toEqual([good.projectId]);
  });
});

function createPathPolicyEqual(a: string, b: string): boolean {
  return mod.deps.policy.equal(a, b);
}

