import { randomUUID } from "node:crypto";
import {
  pingDataSchema,
  pingPayloadSchema,
  SYSTEM_PING,
  type PingData,
} from "../../shared/contracts/index.js";
import { agentCommands } from "./agents/agentCommands.js";
import { createCollaborationCommands, type CollaborationCommandDeps } from "./collaboration/collaborationCommands.js";
import { CommandRegistry, defineCommand } from "./commands.js";
import { createOrchestrationCommands, type OrchestrationCommandOptions } from "./orchestration/orchestrationCommands.js";
import { createApprovalCommands, type ApprovalCommandDeps } from "./permissions/approvalCommands.js";
import { createDefaultProjectDeps } from "./projects/defaults.js";
import type { ProjectModuleDeps } from "./projects/ports.js";
import { createProjectCommands } from "./projects/projectCommands.js";
import { createDefaultRuntimeDeps, type RuntimeModuleDeps } from "./runtime/ports.js";
import { createRuntimeCommands } from "./runtime/runtimeCommands.js";
import { createSessionCommands, type SessionCommandDeps } from "./sessions/sessionCommands.js";
import { taskCommands } from "./tasks/taskCommands.js";

export const SYSTEM_EVENT_SOURCE = "system.diagnostics";

/**
 * SKELETON / DIAGNOSTIC command (kept on purpose): appends one SystemPinged event so the whole
 * browser -> API -> SQLite -> journal -> bus path and idempotent replay can be observed end to end.
 */
export const pingCommand = defineCommand({
  name: SYSTEM_PING,
  payloadSchema: pingPayloadSchema,
  handler: (tx, payload, ctx) => {
    const pingId = randomUUID();
    const event = tx.appendEvent({
      entityType: "system",
      entityId: pingId,
      eventType: "SystemPinged",
      occurredAt: ctx.now(),
      source: SYSTEM_EVENT_SOURCE,
      correlationId: ctx.correlationId,
      payload: payload.note === undefined ? {} : { note: payload.note },
    });
    // Evidence is derived from the appended event (verified, owner source system.diagnostics).
    const data: PingData = pingDataSchema.parse({ pingId, eventId: event.eventId, seq: event.seq });
    return { data };
  },
});

/** Every command reachable from the browser. Adding an operation is an explicit edit here. */
export type DefaultRegistryOptions = {
  /** MOD-03 collaborators (real filesystem and host platform by default); tests inject fakes. */
  projects?: ProjectModuleDeps;
  /** MOD-01 collaborators (real CLI adapters and filesystem by default); tests inject fakes. */
  runtime?: RuntimeModuleDeps;
  /** MOD-05 collaborators (port, supervisor, workspace guard). Without them the session.* operations are not registered. */
  sessions?: SessionCommandDeps;
  /** MOD-09 service (authorization, decisions). Without it the approval.* operations are not registered. */
  approvals?: ApprovalCommandDeps;
  /** MOD-06 service (message and handoff operations). Without it the collaboration.* operations are not registered. */
  collaboration?: CollaborationCommandDeps;
  /** MOD-07: how pause/resume read the dispatch gate (the real reader by default). */
  orchestration?: OrchestrationCommandOptions;
};

export function createDefaultCommandRegistry(options: DefaultRegistryOptions = {}): CommandRegistry {
  return new CommandRegistry([
    pingCommand,
    ...createProjectCommands(options.projects ?? createDefaultProjectDeps()),
    ...agentCommands,
    ...taskCommands,
    ...createRuntimeCommands(options.runtime ?? createDefaultRuntimeDeps()),
    ...(options.sessions === undefined ? [] : createSessionCommands(options.sessions)),
    ...(options.approvals === undefined ? [] : createApprovalCommands(options.approvals)),
    ...(options.collaboration === undefined ? [] : createCollaborationCommands(options.collaboration)),
    ...createOrchestrationCommands(options.orchestration),
  ]);
}
