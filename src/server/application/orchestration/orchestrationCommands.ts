import type { Command } from "../commands.js";
import { createRunCommands } from "./runCommands.js";
import { createWorkflowCommands } from "./workflowCommands.js";

/** Every MOD-07 operation reachable from the browser (7a: definitions and the confirmed start of a queued run). */
export function createOrchestrationCommands(): Command[] {
  return [...createWorkflowCommands(), ...createRunCommands()];
}
