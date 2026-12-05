import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiResult, EvidenceRef } from "../../src/shared/contracts/index.js";
import { envelope } from "./helpers/agentsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import {
  addDependency,
  command,
  createAgent,
  createTask,
  get,
  ownerCriterion,
  ownerStatus,
  readTask,
  REQUIRED_PAIR,
  seedProject,
  setStatus,
  startTask,
  taskDetailResult,
  taskListResult,
} from "./helpers/tasksKit.js";

let h: Harness;
let auth: Auth;
let projectId: string;

beforeEach(async () => {
  h = await startHarness();
  auth = await h.login();
  projectId = seedProject(h);
});

afterEach(async () => {
  await h.close();
});

const errorOf = (body: ApiResult<unknown>) => {
  if (body.ok) throw new Error("expected a failure");
  return body.error;
};

function eventsOf(type: string) {
  return h.container.journal.readAfter(0, 1000).filter((event) => event.eventType === type);
}

describe("task.create", () => {
  it("creates a pending task with its criteria, separate roles and an initial history row", async () => {
    const owner = await createAgent(h, auth, { name: "Owner" });
    const dev = await createAgent(h, auth, { name: "Dev" });
    const reviewer = await createAgent(h, auth, { name: "Reviewer" });
    const detail = await createTask(h, auth, projectId, {
      title: "  Ship it  ",
      description: "Secret long description",
      priority: "high",
      ownerAgentId: owner.agentId,
      contributorAgentIds: [dev.agentId],
      reviewerAgentIds: [reviewer.agentId],
      acceptanceCriteria: [...REQUIRED_PAIR, { description: "Nice to have", required: false }],
    });
    expect(detail.task).toMatchObject({
      projectId,
      title: "Ship it",
      priority: "high",
      lifecycle: "pending",
      ownerAgentId: owner.agentId,
      contributorAgentIds: [dev.agentId],
      reviewerAgentIds: [reviewer.agentId],
      sessionIds: [],
      runIds: [],
      dispatchEligible: true,
    });
    expect(detail.acceptanceCriteria.map((c) => [c.description, c.required, c.lifecycle, c.evidence])).toEqual([
      ["Tests pass", true, "pending", []],
      ["Docs updated", true, "pending", []],
      ["Nice to have", false, "pending", []],
    ]);
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ from: null, to: "pending", source: "user" });
    expect(detail.prerequisites).toEqual([]);
  });

  it("emits TaskCreated in the same commit without the description or criteria text", async () => {
    const detail = await createTask(h, auth, projectId, {
      description: "Secret long description",
      acceptanceCriteria: REQUIRED_PAIR,
    });
    const [event] = eventsOf("TaskCreated");
    expect(event?.entityId).toBe(detail.task.taskId);
    expect(event?.source).toBe("task-management");
    expect(JSON.stringify(event?.payload)).not.toContain("Secret");
    expect(JSON.stringify(event?.payload)).not.toContain("Tests pass");
    expect(event?.payload).toMatchObject({ criteriaCount: 2, lifecycle: "pending" });
    expect(detail.history[0]?.eventId).toBe(event?.eventId);
  });

  it("returns evidence derived from the committed event", async () => {
    const res = await command(h, auth, "task.create", { projectId, title: "T", priority: "low" });
    expect(res.status).toBe(200);
    expect(res.body.ok && res.body.evidence).toEqual([
      expect.objectContaining({ source: "task-management", status: "verified" }),
    ]);
  });

  it("rejects an unknown, deleted-or-missing owner, contributor or reviewer with TASK_OWNER_INVALID", async () => {
    const live = await createAgent(h, auth, { name: "Live" });
    const gone = await createAgent(h, auth, { name: "Gone", lifecycle: "draft" });
    await command(h, auth, "agent.delete", { agentId: gone.agentId });
    const missing = randomUUID();
    for (const seed of [
      { ownerAgentId: missing },
      { ownerAgentId: gone.agentId },
      { ownerAgentId: live.agentId, contributorAgentIds: [gone.agentId] },
      { ownerAgentId: live.agentId, reviewerAgentIds: [missing] },
    ]) {
      const res = await command(h, auth, "task.create", { projectId, title: "T", priority: "low", ...seed });
      expect(res.status).toBe(422);
      expect(errorOf(res.body).code).toBe("TASK_OWNER_INVALID");
    }
    const list = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}`)).body);
    expect(list.ok && list.data.tasks).toHaveLength(0);
  });

  it("rejects a missing project and an archived project with TASK_PROJECT_INVALID", async () => {
    const archived = seedProject(h, "archived");
    for (const id of [randomUUID(), archived]) {
      const res = await command(h, auth, "task.create", { projectId: id, title: "T", priority: "low" });
      expect(errorOf(res.body).code).toBe("TASK_PROJECT_INVALID");
    }
  });

  it("answers 400 for malformed payloads", async () => {
    const agent = await createAgent(h, auth);
    const base = { projectId, title: "T", priority: "low" };
    const bad: unknown[] = [
      { ...base, title: "   " },
      { ...base, title: "x".repeat(201) },
      { ...base, title: "bad\u0000title" },
      { ...base, description: "x".repeat(10001) },
      { ...base, priority: "urgent" },
      { ...base, lifecycle: "completed" },
      { ...base, projectId: "nope" },
      { ...base, acceptanceCriteria: Array.from({ length: 51 }, () => ({ description: "d", required: true })) },
      { ...base, acceptanceCriteria: [{ description: "x".repeat(1001), required: true }] },
      { ...base, acceptanceCriteria: [{ description: "d", required: true, lifecycle: "verified" }] },
      { ...base, acceptanceCriteria: [{ description: "d" }] },
      { ...base, contributorAgentIds: Array.from({ length: 21 }, () => randomUUID()) },
      { ...base, reviewerAgentIds: [agent.agentId, agent.agentId] },
      { ...base, ownerAgentId: agent.agentId, contributorAgentIds: [agent.agentId] },
      { ...base, ownerAgentId: agent.agentId, reviewerAgentIds: [agent.agentId] },
    ];
    for (const payload of bad) {
      const res = await command(h, auth, "task.create", payload);
      expect(res.status, JSON.stringify(payload).slice(0, 80)).toBe(400);
      expect(errorOf(res.body).code).toBe("VALIDATION_FAILED");
    }
  });

  it("requires a session", async () => {
    const res = await h.post(null, "task.create", envelope({ projectId, title: "T", priority: "low" }));
    expect(res.statusCode).toBe(401);
    const read = await get(h, null, `/api/tasks?projectId=${projectId}`);
    expect(read.status).toBe(401);
  });

  it("replays the same commandId without creating a second task", async () => {
    const commandId = randomUUID();
    const payload = { projectId, title: "Once", priority: "low" };
    const first = await h.post(auth, "task.create", envelope(payload, commandId));
    const second = await h.post(auth, "task.create", envelope(payload, commandId));
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(second.json()).toEqual(first.json());
    const list = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}`)).body);
    expect(list.ok && list.data.tasks).toHaveLength(1);
    const reused = await h.post(auth, "task.create", envelope({ ...payload, title: "Other" }, commandId));
    expect(reused.statusCode).toBe(409);
    expect(errorOf(reused.json<ApiResult<unknown>>()).code).toBe("COMMAND_ID_REUSED");
  });
});

describe("task.update and roles", () => {
  it("updates fields with optimistic concurrency and never touches the lifecycle", async () => {
    const created = await createTask(h, auth, projectId, { description: "first" });
    const res = await command(h, auth, "task.update", {
      taskId: created.task.taskId,
      expectedUpdatedAt: created.task.updatedAt,
      title: "Renamed",
      description: null,
      priority: "high",
    });
    const updated = taskDetailResult.parse(res.body);
    if (!updated.ok) throw new Error("update failed");
    expect(updated.data.task).toMatchObject({ title: "Renamed", priority: "high", lifecycle: "pending" });
    expect(updated.data.task.description).toBeUndefined();
    expect(updated.data.task.updatedAt > created.task.updatedAt).toBe(true);
    expect(eventsOf("TaskUpdated")[0]?.payload).toMatchObject({ changedFields: ["title", "description", "priority"] });

    const stale = await command(h, auth, "task.update", {
      taskId: created.task.taskId,
      expectedUpdatedAt: created.task.updatedAt,
      title: "Stale",
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe("TASK_UPDATE_CONFLICT");

    for (const payload of [
      { taskId: created.task.taskId, expectedUpdatedAt: updated.data.task.updatedAt, lifecycle: "completed" },
      { taskId: created.task.taskId, expectedUpdatedAt: updated.data.task.updatedAt },
    ]) {
      const bad = await command(h, auth, "task.update", payload);
      expect(bad.status).toBe(400);
    }
    const missing = await command(h, auth, "task.update", {
      taskId: randomUUID(),
      expectedUpdatedAt: created.task.updatedAt,
      title: "x",
    });
    expect(missing.status).toBe(404);
    expect(errorOf(missing.body).code).toBe("TASK_NOT_FOUND");
  });

  it("stores owner, contributors and reviewers separately and keeps the owner out of the other lists", async () => {
    const [a, b, c] = [
      await createAgent(h, auth, { name: "A" }),
      await createAgent(h, auth, { name: "B" }),
      await createAgent(h, auth, { name: "C" }),
    ];
    const created = await createTask(h, auth, projectId);
    const res = await command(h, auth, "task.update", {
      taskId: created.task.taskId,
      expectedUpdatedAt: created.task.updatedAt,
      ownerAgentId: a.agentId,
      contributorAgentIds: [b.agentId, c.agentId],
      reviewerAgentIds: [c.agentId],
    });
    const updated = taskDetailResult.parse(res.body);
    if (!updated.ok) throw new Error("update failed");
    expect(updated.data.task).toMatchObject({
      ownerAgentId: a.agentId,
      contributorAgentIds: [b.agentId, c.agentId],
      reviewerAgentIds: [c.agentId],
    });
    const conflict = await command(h, auth, "task.update", {
      taskId: created.task.taskId,
      expectedUpdatedAt: updated.data.task.updatedAt,
      contributorAgentIds: [a.agentId],
    });
    expect(errorOf(conflict.body).code).toBe("TASK_ROLES_INVALID");
    const cleared = taskDetailResult.parse(
      (
        await command(h, auth, "task.update", {
          taskId: created.task.taskId,
          expectedUpdatedAt: updated.data.task.updatedAt,
          ownerAgentId: null,
        })
      ).body,
    );
    expect(cleared.ok && cleared.data.task.ownerAgentId).toBeUndefined();
    const reread = await readTask(h, auth, projectId, created.task.taskId);
    expect(reread.task.contributorAgentIds).toEqual([b.agentId, c.agentId]);
  });

  it("rejects a newly assigned deleted agent but keeps already assigned ones editable", async () => {
    const agent = await createAgent(h, auth, { name: "Soon gone", lifecycle: "draft" });
    const created = await createTask(h, auth, projectId, { ownerAgentId: agent.agentId });
    await command(h, auth, "agent.delete", { agentId: agent.agentId });
    const rename = await command(h, auth, "task.update", {
      taskId: created.task.taskId,
      expectedUpdatedAt: created.task.updatedAt,
      title: "Still editable",
    });
    expect(rename.status).toBe(200);
    const other = await createAgent(h, auth, { name: "Other", lifecycle: "draft" });
    await command(h, auth, "agent.delete", { agentId: other.agentId });
    const reread = await readTask(h, auth, projectId, created.task.taskId);
    const assign = await command(h, auth, "task.update", {
      taskId: created.task.taskId,
      expectedUpdatedAt: reread.task.updatedAt,
      reviewerAgentIds: [other.agentId],
    });
    expect(errorOf(assign.body).code).toBe("TASK_OWNER_INVALID");
  });
});

describe("dependencies and the DAG", () => {
  it("rejects A->B->A atomically and names every task of the cycle", async () => {
    const a = await createTask(h, auth, projectId, { title: "Alpha" });
    const b = await createTask(h, auth, projectId, { title: "Beta" });
    expect((await addDependency(h, auth, a.task.taskId, b.task.taskId)).status).toBe(200);
    const eventsBefore = h.container.journal.latestSeq();
    const res = await addDependency(h, auth, b.task.taskId, a.task.taskId);
    expect(res.status).toBe(409);
    const error = errorOf(res.body);
    expect(error.code).toBe("TASK_DEPENDENCY_CYCLE");
    expect(error.message).toContain(a.task.taskId);
    expect(error.message).toContain(b.task.taskId);
    expect(h.container.journal.latestSeq()).toBe(eventsBefore);
    const list = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}`)).body);
    expect(list.ok && list.data.dependencies).toHaveLength(1);
    const after = await readTask(h, auth, projectId, a.task.taskId);
    expect(after.prerequisites).toEqual([]);
  });

  it("rejects the closing edge of a long cycle A->B->C->A and lists A, B and C", async () => {
    const [a, b, c, d] = [
      await createTask(h, auth, projectId, { title: "A" }),
      await createTask(h, auth, projectId, { title: "B" }),
      await createTask(h, auth, projectId, { title: "C" }),
      await createTask(h, auth, projectId, { title: "D" }),
    ];
    await addDependency(h, auth, a.task.taskId, b.task.taskId);
    await addDependency(h, auth, b.task.taskId, c.task.taskId);
    await addDependency(h, auth, a.task.taskId, d.task.taskId);
    const res = await addDependency(h, auth, c.task.taskId, a.task.taskId);
    expect(res.status).toBe(409);
    const error = errorOf(res.body);
    expect(error.code).toBe("TASK_DEPENDENCY_CYCLE");
    for (const task of [a, b, c]) expect(error.message).toContain(task.task.taskId);
    expect(error.message).not.toContain(d.task.taskId);
    const ok = await addDependency(h, auth, d.task.taskId, c.task.taskId);
    expect(ok.status).toBe(200);
  });

  it("rejects self dependency, cross-project dependency, duplicates and unknown tasks", async () => {
    const other = seedProject(h);
    const a = await createTask(h, auth, projectId);
    const b = await createTask(h, auth, projectId);
    const foreign = await createTask(h, auth, other);
    const self = await addDependency(h, auth, a.task.taskId, a.task.taskId);
    expect(errorOf(self.body).code).toBe("TASK_DEPENDENCY_SELF");
    const cross = await addDependency(h, auth, foreign.task.taskId, a.task.taskId);
    expect(errorOf(cross.body).code).toBe("TASK_DEPENDENCY_CROSS_PROJECT");
    expect((await addDependency(h, auth, a.task.taskId, b.task.taskId)).status).toBe(200);
    const duplicate = await addDependency(h, auth, a.task.taskId, b.task.taskId);
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate.body).code).toBe("TASK_DEPENDENCY_EXISTS");
    const missing = await addDependency(h, auth, randomUUID(), b.task.taskId);
    expect(errorOf(missing.body).code).toBe("TASK_NOT_FOUND");
    const bad = await command(h, auth, "task.addDependency", { predecessorTaskId: a.task.taskId });
    expect(bad.status).toBe(400);
  });

  it("blocks the successor while the predecessor is pending and shows the prerequisite and its state", async () => {
    const pre = await createTask(h, auth, projectId, { title: "Build the base" });
    const succ = await createTask(h, auth, projectId, { title: "Build the roof" });
    const res = await addDependency(h, auth, pre.task.taskId, succ.task.taskId);
    expect(res.status).toBe(200);
    const added = res.body.ok ? (res.body.data as { successor: { task: { lifecycle: string } }; activeTaskUnchanged: boolean }) : undefined;
    expect(added?.successor.task.lifecycle).toBe("blocked");
    expect(added?.activeTaskUnchanged).toBe(false);

    const detail = await readTask(h, auth, projectId, succ.task.taskId);
    expect(detail.task).toMatchObject({ lifecycle: "blocked", dispatchEligible: false });
    expect(detail.prerequisites).toHaveLength(1);
    expect(detail.prerequisites[0]).toMatchObject({
      predecessorTaskId: pre.task.taskId,
      predecessorTitle: "Build the base",
      predecessorLifecycle: "pending",
      lifecycle: "unsatisfied",
    });
    expect(detail.prerequisites[0]?.reason).toContain("Build the base");
    expect(detail.prerequisites[0]?.reason).toContain("pending");
    expect(detail.history.at(-1)).toMatchObject({
      from: "pending",
      to: "blocked",
      source: "dependency",
      relatedTaskId: pre.task.taskId,
    });
    const start = await setStatus(h, auth, succ.task.taskId, "running");
    expect(start.status).toBe(422);
    expect(errorOf(start.body).code).toBe("TASK_PREREQUISITE_UNSATISFIED");
    expect(errorOf(start.body).message).toContain("Build the base");
    const unblock = await setStatus(h, auth, succ.task.taskId, "pending");
    expect(errorOf(unblock.body).code).toBe("TASK_PREREQUISITE_UNSATISFIED");
    const dependent = (await readTask(h, auth, projectId, pre.task.taskId)).dependents;
    expect(dependent.map((d) => d.successorTaskId)).toEqual([succ.task.taskId]);
  });

  it("keeps the successor blocked when the predecessor failed, with the failure reference, and never fails it", async () => {
    const pre = await createTask(h, auth, projectId, { title: "Flaky step" });
    const succ = await createTask(h, auth, projectId, { title: "Depends on flaky" });
    await addDependency(h, auth, pre.task.taskId, succ.task.taskId);
    await startTask(h, auth, pre);
    const failed = ownerStatus(h, {
      taskId: pre.task.taskId,
      to: "failed",
      source: "execution",
      runId: "run-1",
      reason: "exit code 2",
    });
    expect(failed.ok).toBe(true);

    const detail = await readTask(h, auth, projectId, succ.task.taskId);
    const failureEvent = (await readTask(h, auth, projectId, pre.task.taskId)).history.at(-1);
    expect(failureEvent).toMatchObject({ to: "failed", source: "execution", runId: "run-1", reason: "exit code 2" });
    expect(detail.task.lifecycle).toBe("blocked");
    expect(detail.prerequisites[0]).toMatchObject({ lifecycle: "failed", predecessorLifecycle: "failed" });
    expect(detail.prerequisites[0]?.reason).toContain("Flaky step");
    expect(detail.prerequisites[0]?.reason).toContain(failureEvent?.eventId);
    expect(detail.prerequisites[0]?.evidence[0]?.eventId).toBe(failureEvent?.eventId);
    const attempt = await setStatus(h, auth, succ.task.taskId, "pending");
    expect(errorOf(attempt.body).code).toBe("TASK_PREREQUISITE_FAILED");
    const direct = await setStatus(h, auth, succ.task.taskId, "failed");
    expect(errorOf(direct.body).code).toBe("TASK_INVALID_TRANSITION");
    expect((await readTask(h, auth, projectId, succ.task.taskId)).task.lifecycle).toBe("blocked");
  });

  it("marks a cancelled predecessor's dependency blocked", async () => {
    const pre = await createTask(h, auth, projectId, { title: "Dropped" });
    const succ = await createTask(h, auth, projectId);
    await addDependency(h, auth, pre.task.taskId, succ.task.taskId);
    await setStatus(h, auth, pre.task.taskId, "cancelled");
    const detail = await readTask(h, auth, projectId, succ.task.taskId);
    expect(detail.prerequisites[0]).toMatchObject({ lifecycle: "blocked", predecessorLifecycle: "cancelled" });
    expect(detail.task.lifecycle).toBe("blocked");
  });

  it("unblocks the successor to pending when every prerequisite is completed with verified evidence", async () => {
    const one = await createTask(h, auth, projectId, { title: "One", acceptanceCriteria: [REQUIRED_PAIR[0]!] });
    const two = await createTask(h, auth, projectId, { title: "Two", acceptanceCriteria: [REQUIRED_PAIR[0]!] });
    const succ = await createTask(h, auth, projectId, { title: "After both" });
    await addDependency(h, auth, one.task.taskId, succ.task.taskId);
    await addDependency(h, auth, two.task.taskId, succ.task.taskId);
    for (const task of [one, two]) {
      const running = await startTask(h, auth, task);
      const criterion = running.acceptanceCriteria[0]!;
      expect(ownerCriterion(h, task.task.taskId, criterion.acceptanceCriterionId).ok).toBe(true);
      const done = taskDetailResult.parse((await setStatus(h, auth, task.task.taskId, "completed")).body);
      expect(done.ok && done.data.task.lifecycle).toBe("completed");
      const state = await readTask(h, auth, projectId, succ.task.taskId);
      expect(state.task.lifecycle).toBe(task === one ? "blocked" : "pending");
    }
    const ready = await readTask(h, auth, projectId, succ.task.taskId);
    expect(ready.task.dispatchEligible).toBe(true);
    expect(ready.prerequisites.map((p) => p.lifecycle)).toEqual(["satisfied", "satisfied"]);
    expect(ready.prerequisites[0]?.evidence[0]).toMatchObject({ source: "task-management", status: "verified" });
    expect(ready.history.at(-1)).toMatchObject({ from: "blocked", to: "pending", source: "dependency" });
  });

  it("does not silently change a running successor when a prerequisite is added", async () => {
    const pre = await createTask(h, auth, projectId);
    const succ = await createTask(h, auth, projectId);
    await startTask(h, auth, succ);
    const res = await addDependency(h, auth, pre.task.taskId, succ.task.taskId);
    expect(res.status).toBe(200);
    expect(res.body.ok && (res.body.data as { activeTaskUnchanged: boolean }).activeTaskUnchanged).toBe(true);
    const detail = await readTask(h, auth, projectId, succ.task.taskId);
    expect(detail.task.lifecycle).toBe("running");
    expect(detail.task.dispatchEligible).toBe(false);
    const waiting = await setStatus(h, auth, succ.task.taskId, "waiting");
    expect(waiting.status).toBe(200);
    const resume = await setStatus(h, auth, succ.task.taskId, "running");
    expect(errorOf(resume.body).code).toBe("TASK_PREREQUISITE_UNSATISFIED");
  });

  it("refuses new dependencies on a terminal successor and in an archived project", async () => {
    const a = await createTask(h, auth, projectId);
    const b = await createTask(h, auth, projectId);
    await setStatus(h, auth, b.task.taskId, "cancelled");
    const terminal = await addDependency(h, auth, a.task.taskId, b.task.taskId);
    expect(terminal.status).toBe(409);
    expect(errorOf(terminal.body).code).toBe("TASK_TERMINAL_IMMUTABLE");
    const c = await createTask(h, auth, projectId);
    h.container.db.prepare("UPDATE projects SET lifecycle = 'archived' WHERE project_id = ?").run(projectId);
    const archived = await addDependency(h, auth, a.task.taskId, c.task.taskId);
    expect(errorOf(archived.body).code).toBe("TASK_PROJECT_INVALID");
  });
});

describe("completion gate", () => {
  it("rejects completion with the missing required criterion IDs and keeps the task running", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    await startTask(h, auth, created);
    const [first, second] = (await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria;
    const res = await setStatus(h, auth, created.task.taskId, "completed");
    expect(res.status).toBe(422);
    const error = errorOf(res.body);
    expect(error.code).toBe("TASK_ACCEPTANCE_MISSING");
    expect(error.message).toContain(first!.acceptanceCriterionId);
    expect(error.message).toContain(second!.acceptanceCriterionId);
    expect((await readTask(h, auth, projectId, created.task.taskId)).task.lifecycle).toBe("running");
  });

  it("one verified and one pending criterion never completes the task and names only the pending one", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    await startTask(h, auth, created);
    const [first, second] = (await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria;
    expect(ownerCriterion(h, created.task.taskId, first!.acceptanceCriterionId).ok).toBe(true);
    const res = await setStatus(h, auth, created.task.taskId, "completed");
    const error = errorOf(res.body);
    expect(error.code).toBe("TASK_ACCEPTANCE_MISSING");
    expect(error.message).toContain(second!.acceptanceCriterionId);
    expect(error.message).not.toContain(first!.acceptanceCriterionId);
    const detail = await readTask(h, auth, projectId, created.task.taskId);
    expect(detail.task.lifecycle).toBe("running");
    expect(detail.acceptanceCriteria.map((c) => c.lifecycle)).toEqual(["verified", "pending"]);
    expect(detail.acceptanceCriteria[0]?.verifiedAt).toBeDefined();
  });

  it("completes only after every required criterion is verified; optional criteria do not count", async () => {
    const created = await createTask(h, auth, projectId, {
      acceptanceCriteria: [...REQUIRED_PAIR, { description: "Optional", required: false }],
    });
    await startTask(h, auth, created);
    const criteria = (await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria;
    expect(ownerCriterion(h, created.task.taskId, criteria[2]!.acceptanceCriterionId).ok).toBe(true);
    expect(ownerCriterion(h, created.task.taskId, criteria[0]!.acceptanceCriterionId).ok).toBe(true);
    expect(errorOf((await setStatus(h, auth, created.task.taskId, "completed")).body).code).toBe(
      "TASK_ACCEPTANCE_MISSING",
    );
    expect(ownerCriterion(h, created.task.taskId, criteria[1]!.acceptanceCriterionId).ok).toBe(true);
    const done = taskDetailResult.parse((await setStatus(h, auth, created.task.taskId, "completed")).body);
    if (!done.ok) throw new Error("completion failed");
    expect(done.data.task.lifecycle).toBe("completed");
    expect(done.data.history.at(-1)).toMatchObject({ from: "running", to: "completed", source: "user" });
    expect(eventsOf("TaskStatusChanged").at(-1)?.payload).toMatchObject({ to: "completed", source: "user" });
  });

  it("answers TASK_ACCEPTANCE_UNAVAILABLE when required evidence is unavailable", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    await startTask(h, auth, created);
    const [first, second] = (await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria;
    expect(ownerCriterion(h, created.task.taskId, first!.acceptanceCriterionId, "unavailable", []).ok).toBe(true);
    expect(ownerCriterion(h, created.task.taskId, second!.acceptanceCriterionId).ok).toBe(true);
    const res = await setStatus(h, auth, created.task.taskId, "completed");
    expect(errorOf(res.body).code).toBe("TASK_ACCEPTANCE_UNAVAILABLE");
    expect(errorOf(res.body).message).toContain(first!.acceptanceCriterionId);
    const final = ownerCriterion(h, created.task.taskId, first!.acceptanceCriterionId);
    expect(!final.ok && final.error.code).toBe("TASK_CRITERION_FINAL");
  });

  it("never completes a task that has no required criterion", async () => {
    const created = await createTask(h, auth, projectId, {
      acceptanceCriteria: [{ description: "Optional only", required: false }],
    });
    await startTask(h, auth, created);
    expect(errorOf((await setStatus(h, auth, created.task.taskId, "completed")).body).code).toBe(
      "TASK_ACCEPTANCE_MISSING",
    );
    const bare = await createTask(h, auth, projectId);
    await startTask(h, auth, bare);
    expect(errorOf((await setStatus(h, auth, bare.task.taskId, "completed")).body).code).toBe(
      "TASK_ACCEPTANCE_MISSING",
    );
  });

  it("does not let an owner-sourced status change skip the completion gate", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    await startTask(h, auth, created);
    const outcome = ownerStatus(h, { taskId: created.task.taskId, to: "completed", source: "execution", runId: "r" });
    expect(!outcome.ok && outcome.error.code).toBe("TASK_ACCEPTANCE_MISSING");
  });
});

describe("browser acceptance evidence is never verified", () => {
  const claim = (overrides: Partial<EvidenceRef> = {}): EvidenceRef => ({
    source: "runs.verification",
    occurredAt: new Date().toISOString(),
    status: "verified",
    eventId: "forged-event",
    ...overrides,
  });

  it("stores a forged 'verified' item as a pending user claim and leaves the criterion pending", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    await startTask(h, auth, created);
    const criterion = (await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria[0]!;
    const res = await command(h, auth, "task.addAcceptanceEvidence", {
      taskId: created.task.taskId,
      acceptanceCriterionId: criterion.acceptanceCriterionId,
      evidence: [claim(), claim({ source: "user.claimed", status: "pending" })],
    });
    expect(res.status).toBe(200);
    const data = res.body.ok
      ? (res.body.data as { downgraded: number; task: { acceptanceCriteria: { lifecycle: string; evidence: EvidenceRef[] }[] } })
      : undefined;
    expect(data?.downgraded).toBe(1);
    const stored = data?.task.acceptanceCriteria[0];
    expect(stored?.lifecycle).toBe("pending");
    expect(stored?.evidence.map((e) => [e.source, e.status])).toEqual([
      ["user.claimed", "pending"],
      ["user.claimed", "pending"],
    ]);
    expect(eventsOf("AcceptanceEvidenceAdded")[0]?.payload).toMatchObject({ origin: "browser", status: "pending", downgraded: 1 });
    expect(eventsOf("AcceptanceCriterionVerified")).toHaveLength(0);

    const forgedAll = await Promise.all(
      REQUIRED_PAIR.map(async (_c, index) => {
        const criteria = (await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria;
        return command(h, auth, "task.addAcceptanceEvidence", {
          taskId: created.task.taskId,
          acceptanceCriterionId: criteria[index]!.acceptanceCriterionId,
          evidence: [claim()],
        });
      }),
    );
    expect(forgedAll.every((r) => r.status === 200)).toBe(true);
    const completion = await setStatus(h, auth, created.task.taskId, "completed");
    expect(errorOf(completion.body).code).toBe("TASK_ACCEPTANCE_MISSING");
    const detail = await readTask(h, auth, projectId, created.task.taskId);
    expect(detail.task.lifecycle).toBe("running");
    expect(detail.acceptanceCriteria.every((c) => c.lifecycle === "pending")).toBe(true);
  });

  it("rejects extra fields that try to set the criterion state and unknown criteria", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    const criterion = created.acceptanceCriteria[0]!;
    const forged = await command(h, auth, "task.addAcceptanceEvidence", {
      taskId: created.task.taskId,
      acceptanceCriterionId: criterion.acceptanceCriterionId,
      evidence: [claim()],
      lifecycle: "verified",
    });
    expect(forged.status).toBe(400);
    const unknown = await command(h, auth, "task.addAcceptanceEvidence", {
      taskId: created.task.taskId,
      acceptanceCriterionId: randomUUID(),
      evidence: [claim()],
    });
    expect(errorOf(unknown.body).code).toBe("TASK_CRITERION_NOT_FOUND");
    const empty = await command(h, auth, "task.addAcceptanceEvidence", {
      taskId: created.task.taskId,
      acceptanceCriterionId: criterion.acceptanceCriterionId,
      evidence: [],
    });
    expect(empty.status).toBe(400);
  });

  it("exposes no browser command that verifies a criterion", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    for (const operation of ["task.verifyCriterion", "task.recordVerifiedAcceptanceEvidence", "task.complete"]) {
      const res = await command(h, auth, operation, {
        taskId: created.task.taskId,
        acceptanceCriterionId: created.acceptanceCriteria[0]!.acceptanceCriterionId,
      });
      expect(res.status).toBe(404);
    }
  });

  it("makes the internal verifier refuse browser claims, pending evidence and empty evidence", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    const id = created.acceptanceCriteria[0]!.acceptanceCriterionId;
    for (const evidence of [
      [] as EvidenceRef[],
      [claim({ source: "user.claimed" })],
      [claim({ status: "pending" })],
      [claim({ status: "unknown" })],
      [claim(), claim({ status: "pending" })],
    ]) {
      const outcome = ownerCriterion(h, created.task.taskId, id, "verified", evidence);
      expect(!outcome.ok && outcome.error.code).toBe("TASK_EVIDENCE_NOT_OWNER_VERIFIED");
    }
    expect((await readTask(h, auth, projectId, created.task.taskId)).acceptanceCriteria[0]?.lifecycle).toBe("pending");
    const good = ownerCriterion(h, created.task.taskId, id);
    expect(good.ok && good.data.lifecycle).toBe("verified");
    expect(eventsOf("AcceptanceCriterionVerified")).toHaveLength(1);
  });

  it("caps the evidence kept per criterion", async () => {
    const created = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    const id = created.acceptanceCriteria[0]!.acceptanceCriterionId;
    const batch = Array.from({ length: 20 }, () => claim({ status: "pending" }));
    for (let i = 0; i < 10; i += 1) {
      const res = await command(h, auth, "task.addAcceptanceEvidence", {
        taskId: created.task.taskId,
        acceptanceCriterionId: id,
        evidence: batch,
      });
      expect(res.status).toBe(200);
    }
    const over = await command(h, auth, "task.addAcceptanceEvidence", {
      taskId: created.task.taskId,
      acceptanceCriterionId: id,
      evidence: [claim()],
    });
    expect(errorOf(over.body).code).toBe("TASK_EVIDENCE_LIMIT");
  });
});

describe("status transitions", () => {
  it("follows the shared transition map and records every transition", async () => {
    const created = await createTask(h, auth, projectId);
    const id = created.task.taskId;
    expect(errorOf((await setStatus(h, auth, id, "completed")).body).code).toBe("TASK_INVALID_TRANSITION");
    expect(errorOf((await setStatus(h, auth, id, "pending")).body).code).toBe("TASK_INVALID_TRANSITION");
    for (const status of ["running", "waiting", "running"] as const) {
      expect((await setStatus(h, auth, id, status)).status).toBe(200);
    }
    const detail = await readTask(h, auth, projectId, id);
    expect(detail.history.map((r) => [r.from, r.to, r.source])).toEqual([
      [null, "pending", "user"],
      ["pending", "running", "user"],
      ["running", "waiting", "user"],
      ["waiting", "running", "user"],
    ]);
    expect(eventsOf("TaskStatusChanged")).toHaveLength(3);
  });

  it("keeps failed and blocked reserved for their owners", async () => {
    const created = await createTask(h, auth, projectId);
    await startTask(h, auth, created);
    for (const status of ["failed", "blocked"] as const) {
      const res = await setStatus(h, auth, created.task.taskId, status);
      expect(res.status).toBe(422);
      expect(errorOf(res.body).code).toBe("TASK_INVALID_TRANSITION");
    }
    expect(ownerStatus(h, { taskId: created.task.taskId, to: "failed", source: "execution" }).ok).toBe(true);
  });

  it("never moves a terminal task again, in any way", async () => {
    const done = await createTask(h, auth, projectId, { acceptanceCriteria: [REQUIRED_PAIR[0]!] });
    await startTask(h, auth, done);
    const criterion = (await readTask(h, auth, projectId, done.task.taskId)).acceptanceCriteria[0]!;
    ownerCriterion(h, done.task.taskId, criterion.acceptanceCriterionId);
    await setStatus(h, auth, done.task.taskId, "completed");
    const cancelled = await createTask(h, auth, projectId, { acceptanceCriteria: [REQUIRED_PAIR[0]!] });
    await setStatus(h, auth, cancelled.task.taskId, "cancelled");
    const failed = await createTask(h, auth, projectId);
    await startTask(h, auth, failed);
    ownerStatus(h, { taskId: failed.task.taskId, to: "failed", source: "execution" });

    for (const task of [done, cancelled, failed]) {
      const before = await readTask(h, auth, projectId, task.task.taskId);
      for (const status of ["pending", "running", "waiting", "completed", "cancelled", "failed"] as const) {
        const res = await setStatus(h, auth, task.task.taskId, status);
        expect(res.status).toBe(409);
        expect(errorOf(res.body).code).toBe("TASK_TERMINAL_IMMUTABLE");
      }
      const edit = await command(h, auth, "task.update", {
        taskId: task.task.taskId,
        expectedUpdatedAt: before.task.updatedAt,
        title: "Rewrite history",
      });
      expect(edit.status).toBe(409);
      expect(errorOf(edit.body).code).toBe("TASK_TERMINAL_IMMUTABLE");
      const evidence = await command(h, auth, "task.addAcceptanceEvidence", {
        taskId: task.task.taskId,
        acceptanceCriterionId: before.acceptanceCriteria[0]?.acceptanceCriterionId ?? randomUUID(),
        evidence: [{ source: "x", occurredAt: new Date().toISOString(), status: "pending" }],
      });
      expect(errorOf(evidence.body).code).toBe("TASK_TERMINAL_IMMUTABLE");
      expect(ownerStatus(h, { taskId: task.task.taskId, to: "running", source: "recovery" }).ok).toBe(false);
      expect(await readTask(h, auth, projectId, task.task.taskId)).toEqual(before);
    }
  });

  it("answers 409 for a stale expectedUpdatedAt and 404 for an unknown task", async () => {
    const created = await createTask(h, auth, projectId);
    await startTask(h, auth, created);
    const stale = await command(h, auth, "task.setStatus", {
      taskId: created.task.taskId,
      status: "waiting",
      expectedUpdatedAt: created.task.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe("TASK_UPDATE_CONFLICT");
    const missing = await setStatus(h, auth, randomUUID(), "running");
    expect(missing.status).toBe(404);
  });
});

describe("reads", () => {
  it("lists one project's tasks with their criteria and evaluated dependencies in a single read", async () => {
    const other = seedProject(h);
    const a = await createTask(h, auth, projectId, { title: "Parse the input", acceptanceCriteria: REQUIRED_PAIR });
    const b = await createTask(h, auth, projectId, { title: "Render output" });
    await createTask(h, auth, other, { title: "Elsewhere" });
    await addDependency(h, auth, a.task.taskId, b.task.taskId);
    const list = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}`)).body);
    if (!list.ok) throw new Error("list failed");
    expect(list.data.tasks.map((t) => t.title)).toEqual(["Parse the input", "Render output"]);
    expect(list.data.tasks.map((t) => [t.lifecycle, t.dispatchEligible])).toEqual([
      ["pending", true],
      ["blocked", false],
    ]);
    expect(list.data.acceptanceCriteria).toHaveLength(2);
    expect(list.data.dependencies).toHaveLength(1);
    expect(list.data.dependencies[0]).toMatchObject({ lifecycle: "unsatisfied", predecessorTaskId: a.task.taskId });

    const blockedOnly = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}&lifecycle=blocked`)).body);
    expect(blockedOnly.ok && blockedOnly.data.tasks.map((t) => t.title)).toEqual(["Render output"]);
    expect(blockedOnly.ok && blockedOnly.data.dependencies).toHaveLength(1);
    const found = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}&q=parse`)).body);
    expect(found.ok && found.data.tasks.map((t) => t.title)).toEqual(["Parse the input"]);
    const limited = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}&limit=1`)).body);
    expect(limited.ok && limited.data.tasks).toHaveLength(1);
  });

  it("scopes everything to the project: wrong project reads as not found, project is required", async () => {
    const other = seedProject(h);
    const created = await createTask(h, auth, projectId);
    const wrong = await get(h, auth, `/api/tasks/${created.task.taskId}?projectId=${other}`);
    expect(wrong.status).toBe(404);
    expect(errorOf(wrong.body).code).toBe("TASK_NOT_FOUND");
    const noProject = await get(h, auth, `/api/tasks/${created.task.taskId}`);
    expect(noProject.status).toBe(400);
    expect((await get(h, auth, "/api/tasks")).status).toBe(400);
    const unknownProject = await get(h, auth, `/api/tasks?projectId=${randomUUID()}`);
    expect(unknownProject.status).toBe(404);
    expect(errorOf(unknownProject.body).code).toBe("PROJECT_NOT_FOUND");
    const otherList = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${other}`)).body);
    expect(otherList.ok && otherList.data.tasks).toHaveLength(0);
    for (const bad of ["/api/tasks/not-a-uuid?projectId=" + projectId, `/api/tasks?projectId=${projectId}&lifecycle=paused`, `/api/tasks?projectId=${projectId}&x=1`]) {
      expect((await get(h, auth, bad)).status, bad).toBe(400);
    }
  });

  it("keeps tasks and history readable but frozen after the project is archived", async () => {
    const a = await createTask(h, auth, projectId, { acceptanceCriteria: REQUIRED_PAIR });
    h.container.db.prepare("UPDATE projects SET lifecycle = 'archived' WHERE project_id = ?").run(projectId);
    const detail = await readTask(h, auth, projectId, a.task.taskId);
    expect(detail.history).toHaveLength(1);
    const list = taskListResult.parse((await get(h, auth, `/api/tasks?projectId=${projectId}`)).body);
    expect(list.ok && list.data.tasks).toHaveLength(1);
    const create = await command(h, auth, "task.create", { projectId, title: "New", priority: "low" });
    expect(errorOf(create.body).code).toBe("TASK_PROJECT_INVALID");
  });
});
