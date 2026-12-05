import { useEffect, useState } from "react";
import type { AgentConfig, Project } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { AgentsApi, ListFilter } from "./agentsApi.js";

export type ListState =
  | { status: "loading" }
  | { status: "ready"; agents: readonly AgentConfig[] }
  | { status: "error"; error: ApiClientError };

export type ProjectsState =
  | { status: "loading" }
  | { status: "ready"; projects: readonly Project[] }
  | { status: "error"; error: ApiClientError };

/**
 * Loads the agent list. `refreshKey` changes when the shared event stream reports an agent event,
 * `reloadCount` when the user asks to retry; the previous list stays visible while reloading.
 */
export function useAgentList(api: AgentsApi, filter: ListFilter, refreshKey: number, reloadCount: number): ListState {
  const [state, setState] = useState<ListState>({ status: "loading" });
  const { q, lifecycle } = filter;

  useEffect(() => {
    const controller = new AbortController();
    void api.listAgents({ q, lifecycle }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setState(result.ok ? { status: "ready", agents: result.data } : { status: "error", error: result.error });
    });
    return () => {
      controller.abort();
    };
  }, [api, q, lifecycle, refreshKey, reloadCount]);

  return state;
}

export function useProjects(api: AgentsApi, refreshKey: number): ProjectsState {
  const [state, setState] = useState<ProjectsState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void api.listProjects(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setState(result.ok ? { status: "ready", projects: result.data } : { status: "error", error: result.error });
    });
    return () => {
      controller.abort();
    };
  }, [api, refreshKey]);

  return state;
}
