import type { Command } from "../commands.js";
import type { SessionInstructionPort } from "./schedulerPorts.js";
import { createNodeInstructCommand } from "./nodeInstructCommands.js";
import { createNodeRetryCommand } from "./nodeRetryCommands.js";
import { createRunCommands } from "./runCommands.js";
import { createRunControlCommands, type GateObserver } from "./runControlCommands.js";
import { createWorkflowCommands } from "./workflowCommands.js";

export type OrchestrationCommandOptions = {
  /** How the dispatch gate is read to confirm a pause or resume; the real reader unless a test injects another. */
  observeGate?: GateObserver;
  /** How an additional instruction reaches a live session; without it `workflow.node.instruct` answers CAPABILITY_UNVERIFIED. */
  instruction?: SessionInstructionPort;
};

/** Every MOD-07 operation reachable from the browser: definitions, the confirmed start, cancel, pause, resume, stop, node retry and instruction. */
export function createOrchestrationCommands(options: OrchestrationCommandOptions = {}): Command[] {
  return [...createWorkflowCommands(), ...createRunCommands(), ...createRunControlCommands(options.observeGate), createNodeRetryCommand(), createNodeInstructCommand(options.instruction)];
}
