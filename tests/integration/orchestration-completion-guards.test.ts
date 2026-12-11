import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { EvidenceRef } from "../../src/shared/contracts/index.js";
import { createApprovalState } from "../../src/server/application/permissions/approvalState.js";
import { createRunSessionObservation } from "../../src/server/application/sessions/runObservation.js";
import { readAcceptanceEvidence } from "../../src/server/application/tasks/runFacts.js";
import { insertConsumption } from "../../src/server/infrastructure/sqlite/approvalRepository.js";
import { insertHistory, latestEvidence } from "../../src/server/infrastructure/sqlite/sessionRepository.js";
import {
  chain,
  decideApproval,
  endSession,
  launch,
  nodeOf,
  nodeState,
  pendingApproval,
  setupScheduler,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import { createTask, ownerCriterion, readTask } from "./helpers/tasksKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

const evidenceAt = (source: string): EvidenceRef => ({ source, occurredAt: new Date().toISOString(), eventId: randomUUID(), status: "verified" });

describe("what a finished run leaves behind", () => {
  it("a node that was never needed is cancelled(not_needed) when the required ones are completed; the run completes", async () => {
    env = await setupScheduler();
    const shape = {
      nodes: [nodeOf("req", env.taskA, env.agentA), nodeOf("opt", env.taskB, env.agentB, false)],
      edges: [{ from: "req", to: "opt" }],
    };
    const run = await launch(env, shape, { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "req").state === "running", "req runs");
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(first, "req").sessionId!);
    const done = await until(env, run.run.runId, (read) => read.run.status === "completed", "run completes");
    expect(nodeState(done, "req").state).toBe("completed");
    expect(nodeState(done, "opt")).toMatchObject({ state: "cancelled", cause: { kind: "not_needed" } });
    expect(nodeState(done, "opt").attempts).toEqual([]);
  });

  it("the attempt that ended carries the evidence of its session, not only the scheduler's own", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(first, "build").sessionId!;
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, sessionId);
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "completed", "build completes");
    const db = env.h.container.db;
    const sessionEvidence = latestEvidence(db, sessionId);
    expect(sessionEvidence.length).toBeGreaterThan(0);
    const row = db
      .prepare(
        `SELECT h.evidence_json FROM node_attempt_state_history h JOIN node_attempts a ON a.attempt_id = h.attempt_id
          WHERE a.session_id = ? AND h.to_state = 'completed'`,
      )
      .get(sessionId) as { evidence_json: string };
    const stored = JSON.parse(row.evidence_json) as EvidenceRef[];
    for (const item of sessionEvidence) expect(stored).toContainEqual(item);
    expect(stored.length).toBeGreaterThan(sessionEvidence.length);
  });
});

describe("what MOD-04, MOD-05 and MOD-09 let a run read", () => {
  it("acceptance evidence is read from the REQUIRED criteria only", async () => {
    env = await setupScheduler();
    const detail = await createTask(env.h, env.auth, env.projectId, {
      ownerAgentId: env.agentA,
      acceptanceCriteria: [
        { description: "Needed", required: true },
        { description: "Nice to have", required: false },
      ],
    });
    const taskId = detail.task.taskId;
    const fresh = await readTask(env.h, env.auth, env.projectId, taskId);
    const [needed, optional] = [fresh.acceptanceCriteria.find((c) => c.required)!, fresh.acceptanceCriteria.find((c) => !c.required)!];
    const requiredEvidence = evidenceAt("runs.verification");
    const optionalEvidence = evidenceAt("optional.source");
    ownerCriterion(env.h, taskId, optional.acceptanceCriterionId, "verified", [optionalEvidence]);
    expect(readAcceptanceEvidence(env.h.container.db, taskId)).toEqual({ verified: false, evidence: [] });
    ownerCriterion(env.h, taskId, needed.acceptanceCriterionId, "verified", [requiredEvidence]);
    const read = readAcceptanceEvidence(env.h.container.db, taskId);
    expect(read.verified).toBe(true);
    expect(read.evidence).toEqual([requiredEvidence]);
  });

  it("a session is `verified` only when the evidence of its latest state says so", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(running, "build").sessionId!;
    const db = env.h.container.db;
    const observation = createRunSessionObservation(db);
    expect(observation.observe(sessionId)?.verified).toBe(true);
    const row = (status: EvidenceRef["status"]) =>
      insertHistory(db, {
        sessionId,
        from: "running",
        to: "running",
        reasonCode: "SESSION_STOP_UNKNOWN",
        evidence: [{ source: "runtime", occurredAt: new Date().toISOString(), status }],
        correlationId: randomUUID(),
        at: new Date().toISOString(),
      });
    row("unknown");
    expect(observation.observe(sessionId)?.verified).toBe(false);
    row("verified");
    expect(observation.observe(sessionId)?.verified).toBe(true);
    expect(observation.observe(randomUUID())).toBeUndefined();
  });

  it("an approval is `approved` only while it is unused: used, withdrawn, denied or unknown are not", async () => {
    env = await setupScheduler();
    const state = createApprovalState(env.h.container.db);
    const pending = await pendingApproval(env, "p.txt");
    expect(state.stateOf(pending.approvalId)).toBe("pending");
    expect((await decideApproval(env, pending, "approve")).ok).toBe(true);
    expect(state.stateOf(pending.approvalId)).toBe("approved");
    insertConsumption(env.h.container.db, { approvalId: pending.approvalId, consumedAt: new Date().toISOString(), correlationId: randomUUID() });
    expect(state.stateOf(pending.approvalId)).toBe("closed");

    const withdrawn = await pendingApproval(env, "w.txt");
    await decideApproval(env, withdrawn, "approve");
    await decideApproval(env, withdrawn, "cancel");
    expect(state.stateOf(withdrawn.approvalId)).toBe("closed");
    const denied = await pendingApproval(env, "d.txt");
    await decideApproval(env, denied, "deny");
    expect(state.stateOf(denied.approvalId)).toBe("closed");
    expect(state.stateOf(randomUUID())).toBeUndefined();
  });
});
