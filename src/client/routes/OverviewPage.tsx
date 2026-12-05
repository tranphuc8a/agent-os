import { useEffect, useState } from "react";
import { apiResultSchema, healthSchema } from "../../shared/contracts/index.js";

const healthResult = apiResultSchema(healthSchema);

type State = { kind: "loading" } | { kind: "ok" } | { kind: "error"; message: string };

async function fetchHealth(signal: AbortSignal): Promise<State> {
  const response = await fetch("/api/health", { signal });
  const result = healthResult.parse(await response.json());
  return result.ok ? { kind: "ok" } : { kind: "error", message: result.error.message };
}

export function OverviewPage() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal).then(setState, (error: unknown) => {
      if (controller.signal.aborted) return;
      setState({ kind: "error", message: error instanceof Error ? error.message : "Request failed" });
    });
    return () => { controller.abort(); };
  }, []);

  return (
    <main>
      <h1>Agent OS</h1>
      <h2>Overview</h2>
      <p role="status">
        Backend:{" "}
        {state.kind === "loading" && "checking..."}
        {state.kind === "ok" && "healthy"}
        {state.kind === "error" && `unavailable (${state.message})`}
      </p>
    </main>
  );
}
