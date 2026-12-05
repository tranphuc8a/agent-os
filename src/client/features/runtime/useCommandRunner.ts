import { useState, useSyncExternalStore } from "react";
import { createCommandRunner, type CommandRunner, type RunnerSnapshot } from "./commandRunner.js";

/** One runner per mounted page; its state drives button busy flags and the live regions. */
export function useCommandRunner(): { runner: CommandRunner; snapshot: RunnerSnapshot } {
  const [runner] = useState(() => createCommandRunner());
  const snapshot = useSyncExternalStore(runner.subscribe, runner.getSnapshot, runner.getSnapshot);
  return { runner, snapshot };
}
