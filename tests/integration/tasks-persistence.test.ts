import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentSchemaVersion } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import { envelope } from "./helpers/agentsKit.js";
import { startHarness, type Harness } from "./helpers/harness.js";
import {
  addDependency,
  command,
  createAgent,
  createTask,
  get,
  ownerCriterion,
  readTask,
  REQUIRED_PAIR,
  seedProject,
  setStatus,
  taskListResult,
} from "./helpers/tasksKit.js";

let tmp: string;
const live: Harness[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-tasks-"));
});

afterEach(async () => {
  for (const h of live.splice(0)) await h.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const taskEventCount = (h: Harness) =>
  h.container.journal.readAfter(0, 1000).filter((event) => event.entityType === "task").length;

async function open(dbPath?: string): Promise<Harness> {
  const h = await startHarness(dbPath === undefined ? {} : { dbPath, dataDir: tmp });
  live.push(h);
  return h;
}

describe("migration 5 (tasks, roles, dependencies, criteria, status history)", () => {
  it("is appended after the shipped migrations and reaches the latest version", async () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_m, i) => i + 1));
    expect(MIGRATIONS.find((m) => m.version === 5)?.name).toBe("tasks_dependencies_acceptance");
    const h = await open();
    expect(currentSchemaVersion(h.container.db)).toBe(MIGRATIONS.length);
    const tables = h.container.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tasks','task_roles','task_dependencies','acceptance_criteria','task_status_history')",
      )
      .all();
    expect(tables).toHaveLength(5);
  });

  it("makes task_status_history and task_dependencies append-only and tasks undeletable (triggers)", async () => {
    const h = await open();
    const auth = await h.login();
    const projectId = seedProject(h);
    const a = await createTask(h, auth, projectId);
    const b = await createTask(h, auth, projectId);
    await addDependency(h, auth, a.task.taskId, b.task.taskId);
    const { db } = h.container;
    expect(() => db.prepare("UPDATE task_status_history SET to_lifecycle = 'completed'").run()).toThrow(/append-only: UPDATE rejected/);
    expect(() => db.prepare("DELETE FROM task_status_history").run()).toThrow(/append-only: DELETE rejected/);
    expect(() => db.prepare("UPDATE task_dependencies SET created_at = 'x'").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM task_dependencies").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM tasks WHERE task_id = ?").run(a.task.taskId)).toThrow(/never physically deleted/);
    const history = await readTask(h, auth, projectId, a.task.taskId);
    expect(history.history).toHaveLength(1);
  });

  it("enforces dependency integrity in the schema: no self edge, no duplicate pair, real tasks only", async () => {
    const h = await open();
    const auth = await h.login();
    const projectId = seedProject(h);
    const a = await createTask(h, auth, projectId);
    const b = await createTask(h, auth, projectId);
    const { db } = h.container;
    const insert = (pred: string, succ: string) =>
      db
        .prepare(
          "INSERT INTO task_dependencies (dependency_id, project_id, predecessor_task_id, successor_task_id, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(randomUUID(), projectId, pred, succ, "2026-12-01T00:00:00.000Z");
    expect(() => insert(a.task.taskId, a.task.taskId)).toThrow(/CHECK/);
    expect(() => insert(a.task.taskId, randomUUID())).toThrow(/FOREIGN KEY/);
    expect(() => insert(a.task.taskId, b.task.taskId)).not.toThrow();
    expect(() => insert(a.task.taskId, b.task.taskId)).toThrow(/UNIQUE/);
  });

  it("allows one owner per task and rejects unknown lifecycle, priority and agents", async () => {
    const h = await open();
    const auth = await h.login();
    const projectId = seedProject(h);
    const agent = await createAgent(h, auth, { name: "Owner" });
    const other = await createAgent(h, auth, { name: "Other" });
    const task = await createTask(h, auth, projectId, { ownerAgentId: agent.agentId });
    const { db } = h.container;
    const role = (agentId: string, kind: string) =>
      db.prepare("INSERT INTO task_roles (task_id, role, agent_id, position) VALUES (?, ?, ?, 0)").run(task.task.taskId, kind, agentId);
    expect(() => role(other.agentId, "owner")).toThrow(/UNIQUE/);
    expect(() => role(randomUUID(), "reviewer")).toThrow(/FOREIGN KEY/);
    expect(() => role(other.agentId, "admin")).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE tasks SET lifecycle = 'paused'").run()).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE tasks SET priority = 'urgent'").run()).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO tasks (task_id, project_id, title, priority, lifecycle, search_text, created_at, updated_at) VALUES (?, ?, 't', 'low', 'pending', 't', 'x', 'x')",
        )
        .run(randomUUID(), randomUUID()),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe("restart durability", () => {
  it("keeps tasks, roles, criteria, dependencies, history and replay; a running task never becomes completed", async () => {
    const dbPath = path.join(tmp, "agent-os.db");
    const first = await open(dbPath);
    const auth = await first.login();
    const projectId = seedProject(first);
    const owner = await createAgent(first, auth, { name: "Owner" });
    const dev = await createAgent(first, auth, { name: "Dev" });
    const createId = randomUUID();
    const payload = {
      projectId,
      title: "Long running",
      priority: "high",
      ownerAgentId: owner.agentId,
      contributorAgentIds: [dev.agentId],
      acceptanceCriteria: REQUIRED_PAIR,
    };
    const created = await first.post(auth, "task.create", envelope(payload, createId));
    const running = await createTask(first, auth, projectId, { title: "Dependent" });
    const task = created.json<{ data: { task: { taskId: string } } }>().data.task;
    await addDependency(first, auth, task.taskId, running.task.taskId);
    expect((await setStatus(first, auth, task.taskId, "running")).status).toBe(200);
    const [one] = (await readTask(first, auth, projectId, task.taskId)).acceptanceCriteria;
    ownerCriterion(first, task.taskId, one!.acceptanceCriterionId);
    const before = await readTask(first, auth, projectId, task.taskId);
    const countBefore = taskEventCount(first);
    await first.close();

    const second = await open(dbPath);
    const auth2 = await second.login();
    expect(taskEventCount(second)).toBe(countBefore);
    const after = await readTask(second, auth2, projectId, task.taskId);
    expect(after).toEqual(before);
    expect(after.task).toMatchObject({
      lifecycle: "running",
      ownerAgentId: owner.agentId,
      contributorAgentIds: [dev.agentId],
      dispatchEligible: false,
    });
    expect(after.acceptanceCriteria.map((c) => c.lifecycle)).toEqual(["verified", "pending"]);
    const blocked = await readTask(second, auth2, projectId, running.task.taskId);
    expect(blocked.task.lifecycle).toBe("blocked");
    expect(blocked.prerequisites[0]?.lifecycle).toBe("unsatisfied");

    const completion = await setStatus(second, auth2, task.taskId, "completed");
    expect(completion.status).toBe(422);
    expect((await readTask(second, auth2, projectId, task.taskId)).task.lifecycle).toBe("running");

    const replay = await second.post(auth2, "task.create", envelope(payload, createId));
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.json()).toEqual(created.json());
    const list = taskListResult.parse((await get(second, auth2, `/api/tasks?projectId=${projectId}`)).body);
    expect(list.ok && list.data.tasks).toHaveLength(2);
    expect(list.ok && list.data.dependencies).toHaveLength(1);

    const cycle = await command(second, auth2, "task.addDependency", {
      predecessorTaskId: running.task.taskId,
      successorTaskId: task.taskId,
    });
    expect(cycle.status).toBe(409);
  });
});
