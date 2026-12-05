import { useMemo } from "react";
import type { AgentConfig, Project, RuntimeDescriptor, TaskView } from "../../../shared/contracts/index.js";
import type { ClientResult } from "../../api/client.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { useRemote, type Remote } from "../projects/useRemote.js";
import { makeReferences, taskProjectIds, type References } from "./referenceData.js";
import type { SessionsApi } from "./sessionsApi.js";
import { useReconnectCount } from "./streamHooks.js";

export type ReferenceHandle = {
  refs: References;
  runtimes: Remote<RuntimeDescriptor[]>;
  projects: Remote<Project[]>;
  agents: Remote<AgentConfig[]>;
};

async function loadTasks(api: SessionsApi, projectIds: readonly string[], signal: AbortSignal): Promise<ClientResult<TaskView[]>> {
  const results = await Promise.all(projectIds.map((projectId) => api.listTasks(projectId, signal)));
  const tasks: TaskView[] = [];
  for (const result of results) {
    if (!result.ok) return result;
    tasks.push(...result.data);
  }
  return { ok: true, data: tasks, evidence: [] };
}

/**
 * Names for the runtimes/projects/agents/tasks sessions link to. Failures only cost the names (a short id is shown),
 * never the session data itself, so they are not surfaced as page errors.
 */
export function useReferenceData(
  api: SessionsApi,
  sessions: readonly { taskId?: string; projectId?: string }[],
  stream: EventStreamSnapshot,
): ReferenceHandle {
  const reconnects = useReconnectCount(stream.status);
  const runtimes = useRemote((signal) => api.listRuntimes(signal), "runtimes", reconnects);
  const projects = useRemote((signal) => api.listProjects(signal), "projects", reconnects);
  const agents = useRemote((signal) => api.listAgents(signal), "agents", reconnects);
  const projectIds = taskProjectIds(sessions);
  const tasks = useRemote((signal) => loadTasks(api, projectIds, signal), `tasks:${projectIds.join(",")}`, reconnects);
  const refs = useMemo(
    () =>
      makeReferences({
        runtimes: runtimes.state.data ?? [],
        projects: projects.state.data ?? [],
        agents: agents.state.data ?? [],
        tasks: tasks.state.data ?? [],
      }),
    [runtimes.state.data, projects.state.data, agents.state.data, tasks.state.data],
  );
  return { refs, runtimes, projects, agents };
}
