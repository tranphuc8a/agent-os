import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { revalidateProjects } from "../../src/server/application/projects/revalidate.js";
import { createDefaultProjectDeps } from "../../src/server/application/projects/defaults.js";
import { createWorkspaceInspector } from "../../src/server/infrastructure/filesystem/workspaceInspector.js";
import { countGrants } from "../../src/server/infrastructure/sqlite/projectRepository.js";
import {
  apiResultSchema,
  archiveProjectDataSchema,
  createProjectDataSchema,
  projectDetailSchema,
  projectListSchema,
  updateProjectDataSchema,
  validateWorkspaceDataSchema,
  type ApiResult,
  type ProjectDetail,
} from "../../src/shared/contracts/index.js";
import { isPosixRoot, isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { setupProjectModule } from "../helpers/projectKit.js";
import { HOST_HEADER, startHarness, type Auth, type Harness } from "./helpers/harness.js";

let tmp: TempDir;
let ws: string;
const live: Harness[] = [];

beforeEach(() => {
  tmp = makeTempDir("agent-os-projects-");
  ws = path.join(tmp.root, "workspace");
  fs.mkdirSync(ws);
});

afterEach(async () => {
  for (const h of live.splice(0)) await h.close();
  if (fs.existsSync(ws)) fs.chmodSync(ws, 0o755);
  tmp.cleanup();
});

async function boot(options: Parameters<typeof startHarness>[0] = {}): Promise<{ h: Harness; auth: Auth }> {
  const h = await startHarness(options);
  live.push(h);
  return { h, auth: await h.login() };
}

const envelope = (payload: unknown, commandId: string = randomUUID()) => ({
  commandId,
  correlationId: randomUUID(),
  payload,
});

function get(h: Harness, auth: Auth | null, url: string): Promise<LightMyRequestResponse> {
  return h.app.inject({
    method: "GET",
    url,
    headers: { host: HOST_HEADER, ...(auth === null ? {} : { cookie: auth.cookie }) },
  });
}

async function command<T>(
  h: Harness,
  auth: Auth,
  operation: string,
  payload: unknown,
  schema: Parameters<typeof apiResultSchema>[0],
): Promise<{ status: number; result: ApiResult<T> }> {
  const res = await h.post(auth, operation, envelope(payload));
  return { status: res.statusCode, result: apiResultSchema(schema).parse(res.json()) as ApiResult<T> };
}

async function createProject(h: Harness, auth: Auth, workspacePath: string, extra: Record<string, unknown> = {}) {
  const { status, result } = await command(h, auth, "project.create", { name: "Demo", workspacePath, ...extra }, createProjectDataSchema);
  if (!result.ok) throw new Error(`create failed ${status}`);
  return result.data as ReturnType<typeof createProjectDataSchema.parse>;
}

const eventTypes = (h: Harness): string[] => h.container.journal.readAfter(0, 1000).map((e) => e.eventType);

describe("project.create", () => {
  it("existing readable directory -> active/available, granted, with verified evidence linked to the event", async () => {
    const { h, auth } = await boot();
    const data = await createProject(h, auth, ws, { name: "  Dự án một ", metadata: { team: "alpha" } });
    expect(data.project).toMatchObject({ name: "Dự án một", lifecycle: "active", accessibility: "available", metadata: { team: "alpha" } });
    expect(data.grant).toMatchObject({ lifecycle: "granted", scope: "project_workspace", projectId: data.project.projectId });
    expect(data.inspection).toMatchObject({ code: null, reason: "ok", check: { insideWorkspace: true, accessibility: "available" } });

    const created = h.container.journal.readAfter(0, 10);
    expect(created.map((e) => e.eventType)).toEqual(["ProjectCreated", "WorkspaceGrantChanged"]);
    expect(created[0]).toMatchObject({ entityType: "project", entityId: data.project.projectId, source: "project-management" });
    expect(data.project.accessibilityEvidence[0]).toMatchObject({
      source: "filesystem.inspection",
      status: "verified",
      eventId: created[0]?.eventId,
    });
    expect(data.project.accessibilityCheckedAt).toBe(data.project.createdAt);
  });

  it("returns evidence derived from the committed event", async () => {
    const { h, auth } = await boot();
    const res = await h.post(auth, "project.create", envelope({ name: "E", workspacePath: ws }));
    const body = apiResultSchema(createProjectDataSchema).parse(res.json());
    if (!body.ok) throw new Error("expected ok");
    expect(body.evidence).toHaveLength(2);
    for (const item of body.evidence) expect(item).toMatchObject({ status: "verified", source: "project-management" });
  });

  it("missing directory -> saved as draft with invalid accessibility, grant pending", async () => {
    const { h, auth } = await boot();
    const missing = path.join(tmp.root, "not-there");
    const data = await createProject(h, auth, missing);
    expect(data.project).toMatchObject({ lifecycle: "draft", accessibility: "invalid" });
    expect(data.grant.lifecycle).toBe("pending");
    expect(data.grant.grantedAt).toBeUndefined();
    expect(data.inspection).toMatchObject({ code: "PROJECT_WORKSPACE_INVALID", reason: "missing" });
    expect(fs.existsSync(missing)).toBe(false);
    const detail = await get(h, auth, `/api/projects/${data.project.projectId}`);
    expect(detail.statusCode).toBe(200);
  });

  it("a regular file is not a workspace -> invalid", async () => {
    const { h, auth } = await boot();
    const file = path.join(ws, "f.txt");
    fs.writeFileSync(file, "x");
    const data = await createProject(h, auth, file);
    expect(data.project.accessibility).toBe("invalid");
    expect(data.inspection.reason).toBe("not_directory");
  });

  it.skipIf(isWindows || isPosixRoot)("unreadable directory -> inaccessible, no execution rights", async () => {
    const { h, auth } = await boot();
    fs.chmodSync(ws, 0o000);
    const data = await createProject(h, auth, ws);
    expect(data.project).toMatchObject({ lifecycle: "draft", accessibility: "inaccessible" });
    expect(data.inspection).toMatchObject({ code: "PROJECT_WORKSPACE_INACCESSIBLE", reason: "permission_denied" });
  });

  it("replaying the commandId returns the identical result and creates nothing twice", async () => {
    const { h, auth } = await boot();
    const body = envelope({ name: "Once", workspacePath: ws });
    const first = await h.post(auth, "project.create", body);
    const second = await h.post(auth, "project.create", body);
    expect(second.statusCode).toBe(200);
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(second.json()).toEqual(first.json());
    expect(eventTypes(h)).toEqual(["ProjectCreated", "WorkspaceGrantChanged"]);
    const list = projectListSchema.parse((await get(h, auth, "/api/projects")).json<{ data: unknown }>().data);
    expect(list.projects).toHaveLength(1);
    const changed = await h.post(auth, "project.create", { ...body, payload: { name: "Other", workspacePath: ws } });
    expect(changed.statusCode).toBe(409);
    expect(changed.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "COMMAND_ID_REUSED" } });
  });

  it("does not leak the workspace path or internals in event payloads", async () => {
    const { h, auth } = await boot();
    await createProject(h, auth, ws, { metadata: { note: "private-note" } });
    const events = h.container.journal.readAfter(0, 100);
    const serialized = JSON.stringify(events.filter((event) => event.eventType !== "WorkspaceGrantChanged"));
    expect(serialized).not.toContain(ws);
    expect(JSON.stringify(events)).not.toContain("private-note");
  });
});

describe("forbidden workspace locations over HTTP", () => {
  it.skipIf(isWindows)("a system directory is refused with 422 PROJECT_WORKSPACE_FORBIDDEN and nothing is stored", async () => {
    const { h, auth } = await boot();
    const res = await h.post(auth, "project.create", envelope({ name: "Sys", workspacePath: "/etc" }));
    expect(res.statusCode).toBe(422);
    expect(res.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_WORKSPACE_FORBIDDEN", source: "project-management" } });
    expect(eventTypes(h)).toEqual([]);
    expect(projectListSchema.parse((await get(h, auth, "/api/projects")).json<{ data: unknown }>().data).projects).toHaveLength(0);
  });

  it("the configured data directory is protected in the real container wiring", async () => {
    const dataDir = path.join(tmp.root, "data");
    const { h, auth } = await boot({ dataDir, app: {} });
    fs.mkdirSync(dataDir, { recursive: true });
    const res = await h.post(auth, "project.create", envelope({ name: "Data", workspacePath: dataDir }));
    expect(res.statusCode).toBe(422);
    expect(res.json<ApiResult<never>>()).toMatchObject({ error: { code: "PROJECT_WORKSPACE_FORBIDDEN" } });
  });
});

describe("payload validation (400 envelope) and session", () => {
  const cases: [string, unknown][] = [
    ["relative workspace path", { name: "x", workspacePath: "relative/dir" }],
    ["empty name", { name: "   ", workspacePath: "/abs" }],
    ["name over 120 chars", { name: "a".repeat(121), workspacePath: "/abs" }],
    ["NUL in path", { name: "x", workspacePath: "/abs\u0000/x" }],
    ["unknown field (browser canonical path)", { name: "x", workspacePath: "/abs", canonicalPath: "/abs" }],
    ["metadata array", { name: "x", workspacePath: "/abs", metadata: [] }],
    ["metadata over 16 KiB", { name: "x", workspacePath: "/abs", metadata: { blob: "x".repeat(17 * 1024) } }],
    ["metadata forbidden key", { name: "x", workspacePath: "/abs", metadata: { constructor: 1 } }],
    ["missing name", { workspacePath: "/abs" }],
    ["filesystem root as workspace", { name: "x", workspacePath: path.parse(process.cwd()).root }],
  ];

  for (const [label, payload] of cases) {
    it(`rejects ${label}`, async () => {
      const { h, auth } = await boot();
      const res = await h.post(auth, "project.create", envelope(payload));
      expect(res.statusCode).toBe(400);
      const body = res.json<ApiResult<never>>();
      expect(body).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED", retryable: false } });
      expect(h.container.journal.latestSeq()).toBe(0);
      expect(res.body).not.toContain("canonicalPath");
    });
  }

  it("rejects a metadata object with an own __proto__ key", async () => {
    const { h, auth } = await boot();
    const metadata: unknown = JSON.parse('{"__proto__":{"polluted":true}}');
    const res = await h.post(auth, "project.create", envelope({ name: "x", workspacePath: ws, metadata }));
    expect(res.statusCode).toBe(400);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("requires a session for commands and reads (401)", async () => {
    const { h } = await boot();
    const post = await h.post(null, "project.create", envelope({ name: "x", workspacePath: ws }));
    expect(post.statusCode).toBe(401);
    expect(post.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "SESSION_REQUIRED" } });
    expect((await get(h, null, "/api/projects")).statusCode).toBe(401);
    expect((await get(h, null, `/api/projects/${randomUUID()}`)).statusCode).toBe(401);
  });

  it("every project operation is allow-listed, an unknown one is 404", async () => {
    const { h, auth } = await boot();
    for (const operation of ["project.create", "project.update", "project.archive", "workspace.validate"]) {
      expect(h.app.hasRoute({ method: "POST", url: "/api/commands/:operation" })).toBe(true);
      const res = await h.post(auth, operation, envelope({}));
      expect(res.statusCode).toBe(400);
    }
    expect((await h.post(auth, "project.delete", envelope({}))).statusCode).toBe(404);
  });
});

describe("project.update", () => {
  it("edits name and metadata, bumps updatedAt, rejects a stale expectedUpdatedAt", async () => {
    const { h, auth } = await boot();
    const created = await createProject(h, auth, ws);
    const { project } = created;
    const edit = await command(h, auth, "project.update", { projectId: project.projectId, expectedUpdatedAt: project.updatedAt, name: "Renamed", metadata: { k: "v" } }, updateProjectDataSchema);
    expect(edit.status).toBe(200);
    if (!edit.result.ok) throw new Error("expected ok");
    const updated = (edit.result.data as ReturnType<typeof updateProjectDataSchema.parse>).project;
    expect(updated).toMatchObject({ name: "Renamed", metadata: { k: "v" }, lifecycle: "active" });
    expect(updated.updatedAt > project.updatedAt).toBe(true);
    expect(updated.createdAt).toBe(project.createdAt);
    expect(eventTypes(h)).toEqual(["ProjectCreated", "WorkspaceGrantChanged", "ProjectUpdated"]);

    const stale = await h.post(auth, "project.update", envelope({ projectId: project.projectId, expectedUpdatedAt: project.updatedAt, name: "Lost update" }));
    expect(stale.statusCode).toBe(409);
    expect(stale.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_CONFLICT", entityId: project.projectId } });
    const after = projectDetailSchema.parse((await get(h, auth, `/api/projects/${project.projectId}`)).json<{ data: unknown }>().data);
    expect(after.project.name).toBe("Renamed");
    expect(eventTypes(h)).toEqual(["ProjectCreated", "WorkspaceGrantChanged", "ProjectUpdated"]);
  });

  it("changing the workspace re-inspects it, revokes the old grant and creates a new one (no implicit scope change)", async () => {
    const { h, auth } = await boot();
    const { project } = await createProject(h, auth, ws);
    const second = path.join(tmp.root, "second");
    fs.mkdirSync(second);
    const res = await command(h, auth, "project.update", { projectId: project.projectId, expectedUpdatedAt: project.updatedAt, workspacePath: second }, updateProjectDataSchema);
    if (!res.result.ok) throw new Error("expected ok");
    const data = res.result.data as ReturnType<typeof updateProjectDataSchema.parse>;
    expect(data.project).toMatchObject({ workspacePath: second, accessibility: "available" });
    expect(data.grant.lifecycle).toBe("granted");
    expect(data.inspection?.check.accessibility).toBe("available");
    expect(countGrants(h.container.db, project.projectId)).toBe(2);
    const live = h.container.db.prepare("SELECT lifecycle FROM workspace_grants WHERE project_id = ? ORDER BY created_at, rowid").all(project.projectId);
    expect(live).toEqual([{ lifecycle: "revoked" }, { lifecycle: "granted" }]);
  });

  it("moving a draft project to an existing directory activates it; moving to a missing one keeps it saved but invalid", async () => {
    const { h, auth } = await boot();
    const draft = (await createProject(h, auth, path.join(tmp.root, "later"))).project;
    expect(draft.lifecycle).toBe("draft");
    const ok = await command(h, auth, "project.update", { projectId: draft.projectId, expectedUpdatedAt: draft.updatedAt, workspacePath: ws }, updateProjectDataSchema);
    if (!ok.result.ok) throw new Error("expected ok");
    const activated = (ok.result.data as ReturnType<typeof updateProjectDataSchema.parse>).project;
    expect(activated).toMatchObject({ lifecycle: "active", accessibility: "available" });
    expect(eventTypes(h)).toContain("WorkspaceAccessibilityChanged");

    const bad = await command(h, auth, "project.update", { projectId: draft.projectId, expectedUpdatedAt: activated.updatedAt, workspacePath: path.join(tmp.root, "gone") }, updateProjectDataSchema);
    if (!bad.result.ok) throw new Error("expected ok");
    expect((bad.result.data as ReturnType<typeof updateProjectDataSchema.parse>).project).toMatchObject({ lifecycle: "active", accessibility: "invalid" });
  });

  it("requires at least one change, knows unknown projects, refuses archived ones", async () => {
    const { h, auth } = await boot();
    const { project } = await createProject(h, auth, ws);
    const none = await h.post(auth, "project.update", envelope({ projectId: project.projectId, expectedUpdatedAt: project.updatedAt }));
    expect(none.statusCode).toBe(400);
    const unknown = await h.post(auth, "project.update", envelope({ projectId: randomUUID(), expectedUpdatedAt: project.updatedAt, name: "x" }));
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_NOT_FOUND" } });
    const archived = await command(h, auth, "project.archive", { projectId: project.projectId }, archiveProjectDataSchema);
    if (!archived.result.ok) throw new Error("expected ok");
    const refused = await h.post(auth, "project.update", envelope({ projectId: project.projectId, expectedUpdatedAt: (archived.result.data as ProjectDetail).project.updatedAt, name: "x" }));
    expect(refused.statusCode).toBe(422);
    expect(refused.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_ARCHIVED" } });
  });
});

describe("project.archive", () => {
  it("archives, keeps every stored record and event, and the project stays readable", async () => {
    const { h, auth } = await boot();
    const { project, grant } = await createProject(h, auth, ws, { metadata: { keep: "me" } });
    const eventsBefore = h.container.journal.latestSeq();
    const res = await command(h, auth, "project.archive", { projectId: project.projectId, expectedUpdatedAt: project.updatedAt }, archiveProjectDataSchema);
    expect(res.status).toBe(200);
    if (!res.result.ok) throw new Error("expected ok");
    const data = res.result.data as ProjectDetail;
    expect(data.project).toMatchObject({ lifecycle: "archived", name: "Demo", workspacePath: ws, metadata: { keep: "me" } });
    expect(data.grant.grantId).toBe(grant.grantId);
    expect(eventTypes(h)).toEqual(["ProjectCreated", "WorkspaceGrantChanged", "ProjectArchived", "WorkspaceGrantChanged"]);
    expect(h.container.journal.latestSeq()).toBe(eventsBefore + 2);
    expect(data.grant).toMatchObject({ lifecycle: "revoked" });
    expect(countGrants(h.container.db, project.projectId)).toBe(1);
    expect(fs.existsSync(ws)).toBe(true);

    const detail = projectDetailSchema.parse((await get(h, auth, `/api/projects/${project.projectId}`)).json<{ data: unknown }>().data);
    expect(detail.project.lifecycle).toBe("archived");
    const archivedOnly = projectListSchema.parse((await get(h, auth, "/api/projects?lifecycle=archived")).json<{ data: unknown }>().data);
    expect(archivedOnly.projects.map((p) => p.projectId)).toEqual([project.projectId]);
    const active = projectListSchema.parse((await get(h, auth, "/api/projects?lifecycle=active")).json<{ data: unknown }>().data);
    expect(active.projects).toHaveLength(0);
  });

  it("archiving twice, a stale expectedUpdatedAt and an unknown project are refused", async () => {
    const { h, auth } = await boot();
    const { project } = await createProject(h, auth, ws);
    const stale = await h.post(auth, "project.archive", envelope({ projectId: project.projectId, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }));
    expect(stale.statusCode).toBe(409);
    expect((await h.post(auth, "project.archive", envelope({ projectId: project.projectId }))).statusCode).toBe(200);
    const again = await h.post(auth, "project.archive", envelope({ projectId: project.projectId }));
    expect(again.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_ARCHIVED" } });
    expect((await h.post(auth, "project.archive", envelope({ projectId: randomUUID() }))).statusCode).toBe(404);
  });
});

describe("workspace.validate", () => {
  it("tracks the real filesystem: invalid -> available -> unchanged -> invalid, events only on change", async () => {
    const { h, auth } = await boot();
    const target = path.join(tmp.root, "appears-later");
    const { project } = await createProject(h, auth, target);
    const validate = () => command(h, auth, "workspace.validate", { projectId: project.projectId }, validateWorkspaceDataSchema);

    const stillMissing = await validate();
    if (!stillMissing.result.ok) throw new Error("expected ok");
    expect((stillMissing.result.data as ReturnType<typeof validateWorkspaceDataSchema.parse>).inspection.code).toBe("PROJECT_WORKSPACE_INVALID");
    expect(eventTypes(h)).toEqual(["ProjectCreated", "WorkspaceGrantChanged"]);

    fs.mkdirSync(target);
    const nowThere = await validate();
    if (!nowThere.result.ok) throw new Error("expected ok");
    const found = nowThere.result.data as ReturnType<typeof validateWorkspaceDataSchema.parse>;
    expect(found.project).toMatchObject({ lifecycle: "active", accessibility: "available" });
    expect(found.grant.lifecycle).toBe("granted");
    expect(eventTypes(h)).toEqual(["ProjectCreated", "WorkspaceGrantChanged", "WorkspaceAccessibilityChanged", "WorkspaceGrantChanged"]);
    expect(h.container.journal.readAfter(0, 10)[2]?.payload).toMatchObject({ previous: "invalid", current: "available", trigger: "validate" });

    const unchanged = await validate();
    if (!unchanged.result.ok) throw new Error("expected ok");
    expect(eventTypes(h)).toHaveLength(4);
    expect(unchanged.result.evidence[0]).toMatchObject({ source: "filesystem.inspection", status: "verified" });

    fs.rmSync(target, { recursive: true });
    const gone = await validate();
    if (!gone.result.ok) throw new Error("expected ok");
    const lost = gone.result.data as ReturnType<typeof validateWorkspaceDataSchema.parse>;
    expect(lost.project).toMatchObject({ lifecycle: "active", accessibility: "invalid" });
    expect(lost.grant.lifecycle).toBe("granted");
    expect(eventTypes(h)).toHaveLength(5);
    expect(eventTypes(h)[4]).toBe("WorkspaceAccessibilityChanged");
  });

  it("does not silently recreate or move a deleted workspace", async () => {
    const { h, auth } = await boot();
    const { project } = await createProject(h, auth, ws);
    fs.rmSync(ws, { recursive: true });
    await command(h, auth, "workspace.validate", { projectId: project.projectId }, validateWorkspaceDataSchema);
    expect(fs.existsSync(ws)).toBe(false);
    const detail = projectDetailSchema.parse((await get(h, auth, `/api/projects/${project.projectId}`)).json<{ data: unknown }>().data);
    expect(detail.project).toMatchObject({ workspacePath: ws, accessibility: "invalid", lifecycle: "active" });
  });

  it("is refused for archived and unknown projects; replay returns the stored outcome", async () => {
    const { h, auth } = await boot();
    const { project } = await createProject(h, auth, ws);
    const body = envelope({ projectId: project.projectId });
    const first = await h.post(auth, "workspace.validate", body);
    const replay = await h.post(auth, "workspace.validate", body);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.json()).toEqual(first.json());
    expect((await h.post(auth, "workspace.validate", envelope({ projectId: randomUUID() }))).statusCode).toBe(404);
    await h.post(auth, "project.archive", envelope({ projectId: project.projectId }));
    const refused = await h.post(auth, "workspace.validate", envelope({ projectId: project.projectId }));
    expect(refused.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_ARCHIVED" } });
  });
});

describe("GET /api/projects (search)", () => {
  it("does not fail with 500 because of one unreadable row: it is skipped and the rest are returned", async () => {
    const { h, auth } = await boot();
    const other = path.join(tmp.root, "other");
    fs.mkdirSync(other);
    await createProject(h, auth, ws, { name: "Good" });
    const bad = await createProject(h, auth, other, { name: "Bad" });
    h.container.db.prepare("UPDATE projects SET metadata_json = '{broken' WHERE project_id = ?").run(bad.project.projectId);
    const res = await get(h, auth, "/api/projects");
    expect(res.statusCode).toBe(200);
    const body = apiResultSchema(projectListSchema).parse(res.json());
    if (!body.ok) throw new Error("expected ok");
    expect(body.data.projects.map((p) => p.name)).toEqual(["Good"]);
  });

  it("finds by name and metadata, ignoring case and Vietnamese diacritics; filters by lifecycle; limits", async () => {
    const { h, auth } = await boot();
    const other = path.join(tmp.root, "other");
    fs.mkdirSync(other);
    const a = await createProject(h, auth, ws, { name: "Dự án Đầu Tiên", metadata: { owner: "Trần Văn A", tags: ["backend"] } });
    const b = await createProject(h, auth, other, { name: "Website", metadata: { owner: "Lê" } });
    await createProject(h, auth, path.join(tmp.root, "nowhere"), { name: "Nháp" });

    const search = async (query: string): Promise<string[]> => {
      const res = await get(h, auth, `/api/projects${query}`);
      expect(res.statusCode).toBe(200);
      const body = apiResultSchema(projectListSchema).parse(res.json());
      if (!body.ok) throw new Error("expected ok");
      return body.data.projects.map((p) => p.name);
    };
    expect(await search("")).toHaveLength(3);
    expect(await search("?q=du%20an")).toEqual(["Dự án Đầu Tiên"]);
    expect(await search("?q=DAU")).toEqual(["Dự án Đầu Tiên"]);
    expect(await search("?q=tran")).toEqual(["Dự án Đầu Tiên"]);
    expect(await search("?q=backend")).toEqual(["Dự án Đầu Tiên"]);
    expect(await search("?q=owner")).toHaveLength(2);
    expect(await search("?q=du%20website")).toEqual([]);
    expect(await search("?lifecycle=draft")).toEqual(["Nháp"]);
    expect(await search("?lifecycle=active&limit=1")).toHaveLength(1);
    expect(await search(`?q=${encodeURIComponent(ws)}`)).toEqual([]);

    await h.post(auth, "project.update", envelope({ projectId: b.project.projectId, expectedUpdatedAt: b.project.updatedAt, name: "Cổng thông tin" }));
    expect(await search("?q=cong%20thong")).toEqual(["Cổng thông tin"]);
    expect(await search("?q=website")).toEqual([]);
    expect(a.project.projectId).not.toBe(b.project.projectId);
  });

  it("rejects bad queries with a 400 envelope that does not echo input", async () => {
    const { h, auth } = await boot();
    for (const query of ["?lifecycle=deleted", "?limit=0", "?limit=abc", "?x=1", `?q=${"a".repeat(201)}`, "?q=a&q=b"]) {
      const res = await get(h, auth, `/api/projects${query}`);
      expect(res.statusCode).toBe(400);
      expect(res.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
      expect(res.body).not.toContain("deleted");
    }
  });

  it("detail: unknown or malformed id -> 404 PROJECT_NOT_FOUND without internals", async () => {
    const { h, auth } = await boot();
    for (const id of [randomUUID(), "not-a-uuid", "..%2F..%2Fetc"]) {
      const res = await get(h, auth, `/api/projects/${id}`);
      expect(res.statusCode).toBe(404);
      expect(res.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "PROJECT_NOT_FOUND" } });
      expect(res.body).not.toMatch(/stack|node_modules|\.ts:/);
    }
  });
});

describe("restart and startup revalidation", () => {
  it("reopening the database revalidates: a deleted workspace is marked invalid, everything else is preserved", async () => {
    const dbPath = path.join(tmp.root, "agent-os.db");
    const first = await startHarness({ dbPath, dataDir: path.join(tmp.root, "data") });
    live.push(first);
    const auth = await first.login();
    const keepDir = path.join(tmp.root, "keep");
    fs.mkdirSync(keepDir);
    const lost = await createProject(first, auth, ws, { name: "Lost", metadata: { a: 1 } });
    const kept = await createProject(first, auth, keepDir, { name: "Kept" });
    const archivedDir = path.join(tmp.root, "arch");
    fs.mkdirSync(archivedDir);
    const archived = await createProject(first, auth, archivedDir, { name: "Archived" });
    await first.post(auth, "project.archive", envelope({ projectId: archived.project.projectId }));
    await first.close();

    fs.rmSync(ws, { recursive: true });
    fs.rmSync(archivedDir, { recursive: true });

    const second = await startHarness({ dbPath, dataDir: path.join(tmp.root, "data") });
    live.push(second);
    expect(second.container.projectRevalidation).toEqual({ checked: 2, changed: 1, failed: 0, failures: [] });
    const auth2 = await second.login();
    const detail = async (id: string) =>
      projectDetailSchema.parse((await get(second, auth2, `/api/projects/${id}`)).json<{ data: unknown }>().data);

    const lostAfter = await detail(lost.project.projectId);
    expect(lostAfter.project).toMatchObject({ name: "Lost", metadata: { a: 1 }, workspacePath: ws, lifecycle: "active", accessibility: "invalid" });
    expect(lostAfter.project.updatedAt).toBe(lost.project.updatedAt);
    expect(lostAfter.project.accessibilityCheckedAt > lost.project.accessibilityCheckedAt).toBe(true);
    expect(lostAfter.grant.grantId).toBe(lost.grant.grantId);
    expect(lostAfter.grant.lifecycle).toBe("granted");
    expect(fs.existsSync(ws)).toBe(false);

    const keptAfter = await detail(kept.project.projectId);
    expect(keptAfter.project.accessibility).toBe("available");
    expect(keptAfter.project.accessibilityCheckedAt).toBe(kept.project.accessibilityCheckedAt);
    expect((await detail(archived.project.projectId)).project).toMatchObject({ lifecycle: "archived", accessibility: "available" });

    const events = second.container.journal.readAfter(0, 100);
    const changed = events.filter((e) => e.eventType === "WorkspaceAccessibilityChanged");
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ entityId: lost.project.projectId, payload: { previous: "available", current: "invalid", trigger: "startup" } });
    expect(lostAfter.project.accessibilityEvidence[0]).toMatchObject({ eventId: changed[0]?.eventId, status: "verified" });

    // Second restart with nothing changed: no further events.
    const seq = second.container.journal.latestSeq();
    await second.close();
    const third = await startHarness({ dbPath, dataDir: path.join(tmp.root, "data") });
    live.push(third);
    expect(third.container.projectRevalidation).toMatchObject({ checked: 2, changed: 0, failed: 0 });
    expect(third.container.journal.latestSeq()).toBe(seq);
  });

  it("recovers: a workspace that reappears is reported available again (and nothing else changes)", async () => {
    const dbPath = path.join(tmp.root, "agent-os.db");
    const first = await startHarness({ dbPath, dataDir: path.join(tmp.root, "data") });
    live.push(first);
    const auth = await first.login();
    const { project } = await createProject(first, auth, ws);
    await first.close();
    fs.rmSync(ws, { recursive: true });
    const second = await startHarness({ dbPath, dataDir: path.join(tmp.root, "data") });
    live.push(second);
    expect(second.container.projectRevalidation.changed).toBe(1);
    await second.close();
    fs.mkdirSync(ws);
    const third = await startHarness({ dbPath, dataDir: path.join(tmp.root, "data") });
    live.push(third);
    expect(third.container.projectRevalidation.changed).toBe(1);
    const auth3 = await third.login();
    const detail = projectDetailSchema.parse((await get(third, auth3, `/api/projects/${project.projectId}`)).json<{ data: unknown }>().data);
    expect(detail.project.accessibility).toBe("available");
    expect(detail.project.lifecycle).toBe("active");
  });

  it("one failing project cannot break the others or the startup", () => {
    const base = createDefaultProjectDeps();
    const mod = setupProjectModule(base);
    try {
      const first = mod.create(ws, { name: "boom" });
      const other = path.join(tmp.root, "other");
      fs.mkdirSync(other);
      const second = mod.create(other, { name: "fine" });
      fs.rmSync(other, { recursive: true });
      const failing = {
        ...base,
        inspector: {
          inspect: (target: string) => {
            if (target === first.project.workspacePath) throw new Error("disk exploded");
            return createWorkspaceInspector(base.policy).inspect(target);
          },
        },
      };
      const summary = revalidateProjects(mod.uow, failing);
      expect(summary).toMatchObject({ checked: 1, changed: 1, failed: 1, failures: [first.project.projectId] });
      const row = mod.db.prepare("SELECT accessibility FROM projects WHERE project_id = ?").get(second.project.projectId);
      expect(row).toEqual({ accessibility: "invalid" });
      const untouched = mod.db.prepare("SELECT accessibility FROM projects WHERE project_id = ?").get(first.project.projectId);
      expect(untouched).toEqual({ accessibility: "available" });
    } finally {
      mod.close();
    }
  });
});

describe("events", () => {
  it("each command publishes its events after commit to the bus", async () => {
    const { h, auth } = await boot();
    const seen: string[] = [];
    h.container.bus.subscribe((event) => {
      seen.push(event.eventType);
    });
    const { project } = await createProject(h, auth, ws);
    await h.post(auth, "project.update", envelope({ projectId: project.projectId, expectedUpdatedAt: project.updatedAt, name: "n" }));
    fs.rmSync(ws, { recursive: true });
    await h.post(auth, "workspace.validate", envelope({ projectId: project.projectId }));
    await h.post(auth, "project.archive", envelope({ projectId: project.projectId }));
    expect(seen).toEqual([
      "ProjectCreated",
      "WorkspaceGrantChanged",
      "ProjectUpdated",
      "WorkspaceAccessibilityChanged",
      "ProjectArchived",
      "WorkspaceGrantChanged",
    ]);
  });
});
