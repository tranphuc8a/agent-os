import type { ParticipantRole } from "../../../shared/contracts/index.js";

export type TaskRoles = {
  ownerAgentId?: string | undefined;
  contributorAgentIds: readonly string[];
  reviewerAgentIds: readonly string[];
};

/** The role MOD-04 assigned to the agent on the task (CE-007); undefined when it has none. */
export function roleOnTask(task: TaskRoles, agentId: string): ParticipantRole | undefined {
  if (task.ownerAgentId === agentId) return "owner";
  if (task.contributorAgentIds.includes(agentId)) return "contributor";
  if (task.reviewerAgentIds.includes(agentId)) return "reviewer";
  return undefined;
}
