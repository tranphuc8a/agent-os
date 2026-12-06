import type { Command } from "../commands.js";
import { createRunCommands } from "./runCommands.js";
import { createRunControlCommands, type GateObserver } from "./runControlCommands.js";
import { createWorkflowCommands } from "./workflowCommands.js";

export type OrchestrationCommandOptions = {
  /** How the dispatch gate is read to confirm a pause or resume; the real reader unless a test injects another. */
  observeGate?: GateObserver;
};

/** Every MOD-07 operation reachable from the browser: definitions, the confirmed start, cancel, pause and resume. */
export function createOrchestrationCommands(options: OrchestrationCommandOptions = {}): Command[] {
  return [...createWorkflowCommands(), ...createRunCommands(), ...createRunControlCommands(options.observeGate)];
}
