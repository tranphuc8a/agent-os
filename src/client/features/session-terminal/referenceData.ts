import {
  TASK_TERMINAL_LIFECYCLES,
  type AgentConfig,
  type Project,
  type RuntimeDescriptor,
  type TaskView,
} from "../../../shared/contracts/index.js";
import { shortId } from "./sessionsView.js";

export type ReferenceData = {
  runtimes: readonly RuntimeDescriptor[];
  projects: readonly Project[];
  agents: readonly AgentConfig[];
  tasks: readonly TaskView[];
};

export const EMPTY_REFERENCE_DATA: ReferenceData = { runtimes: [], projects: [], agents: [], tasks: [] };

export type RefLabel = { label: string; known: boolean };

/** Name lookups for the entities a session links to; an unknown id falls back to a short id, never to nothing. */
export type References = {
  runtime(id: string): RefLabel;
  project(id: string): RefLabel;
  agent(id: string): RefLabel;
  task(id: string): RefLabel;
};

function lookup<T>(items: readonly T[], id: (item: T) => string, name: (item: T) => string, prefix: string) {
  const byId = new Map(items.map((item) => [id(item), name(item)]));
  return (key: string): RefLabel => {
    const found = byId.get(key);
    return found === undefined || found.trim() === "" ? { label: `${prefix} ${shortId(key)}`, known: false } : { label: found, known: true };
  };
}

export function makeReferences(data: ReferenceData): References {
  return {
    runtime: lookup(data.runtimes, (r) => r.runtimeId, (r) => r.name, "Runtime"),
    project: lookup(data.projects, (p) => p.projectId, (p) => p.name, "Project"),
    agent: lookup(data.agents, (a) => a.agentId, (a) => a.name, "Agent"),
    task: lookup(data.tasks, (t) => t.taskId, (t) => t.title, "Task"),
  };
}

/** Distinct project ids of the sessions that link a task (the tasks API is read per project). */
export function taskProjectIds(sessions: readonly { taskId?: string; projectId?: string }[]): string[] {
  const ids = new Set<string>();
  for (const session of sessions) {
    if (session.taskId !== undefined && session.projectId !== undefined) ids.add(session.projectId);
  }
  return [...ids].sort();
}

/** Agents a session can use with the chosen runtime: enabled, and configured for that runtime. */
export function agentsForRuntime(agents: readonly AgentConfig[], runtimeId: string): AgentConfig[] {
  return agents.filter((agent) => agent.lifecycle === "active" && agent.runtimeId === runtimeId);
}

/** Tasks of the chosen project that can still take a session (the backend refuses finished ones). */
export const openTasks = (tasks: readonly TaskView[]): TaskView[] => tasks.filter((task) => !TASK_TERMINAL_LIFECYCLES.includes(task.lifecycle));
