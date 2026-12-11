import { afterEach, describe, expect, it } from "vitest";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import {
  chain,
  controlData,
  controlOf,
  launch,
  manualScheduler,
  readRun,
  rowCount,
  schedulerErrors,
  setupScheduler,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import { command } from "./helpers/agentsKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

describe("a control whose gate cannot be read or whose run has ended", () => {
  it("a control still unknown when its run ends is rejected, never confirmed: nothing is written to the gate afterwards", async () => {
    const observeGate: GateObserver = () => "unknown";
    env = await setupScheduler({ orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(controlData((await controlOf(env, "pause", run.run.runId)).body).control.outcome).toBe("unknown");
    expect((await command(env.h, env.auth, "workflow.run.cancel", { runId: run.run.runId })).status).toBe(200);
    const scheduler = manualScheduler(env);
    scheduler.pass();
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const read = await readRun(env, run.run.runId);
    expect(read.run.status).toBe("cancelled");
    expect(read.controls[0]).toMatchObject({ operation: "pause", outcome: "rejected" });
    expect(rowCount(env, "run_dispatch_gate_history")).toBe(0);
  });

  it("an observer that throws changes nothing: no gate row, whichever way the gate was", async () => {
    let broken = false;
    const observeGate: GateObserver = (db, runId) => {
      if (broken) throw new Error("cannot read");
      return readGateObservation(db, runId);
    };
    env = await setupScheduler({ orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    broken = true;
    const pause = controlData((await controlOf(env, "pause", run.run.runId)).body);
    expect([pause.control.outcome, pause.gate.state, pause.run.status]).toEqual(["unknown", "open", "queued"]);
    expect(rowCount(env, "run_dispatch_gate_history")).toBe(0);

    broken = false;
    const scheduler = manualScheduler(env);
    scheduler.pass();
    const paused = await readRun(env, run.run.runId);
    expect([paused.run.status, paused.gate.state, paused.controls[0]?.outcome]).toEqual(["paused", "closed", "confirmed"]);
    const gateRows = rowCount(env, "run_dispatch_gate_history");

    broken = true;
    const resume = controlData((await controlOf(env, "resume", run.run.runId)).body);
    expect([resume.control.outcome, resume.gate.state, resume.run.status]).toEqual(["unknown", "closed", "paused"]);
    expect(rowCount(env, "run_dispatch_gate_history")).toBe(gateRows);
  });
});
