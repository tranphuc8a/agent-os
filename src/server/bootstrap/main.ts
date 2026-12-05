import { buildApp } from "../http/app.js";
import { loadConfig } from "./config.js";
import { createContainer, type Container } from "./container.js";

/**
 * Total time a shutdown may take before the process exits anyway: the supervisor waits up to 5 s for its
 * stops, and a live session is stopped with SIGTERM + 1.5 s + SIGKILL + 3 s of verification (4.5 s), both at the
 * same time as `app.close()`. Whatever is still alive at the deadline is SIGKILLed by the exit handler below.
 */
const SHUTDOWN_DEADLINE_MS = 8000;

// Startup order: config -> open DB -> migrations -> (recovery, later) -> build app -> listen.
const config = loadConfig(process.env);
const { host, port } = config;

// The logger belongs to the app, which is built after the container; bind it late.
let logListenerError: (error: unknown) => void = (error) => {
  console.error(`agent-os: event listener failed: ${String(error)}`);
};

let container: Container;
try {
  container = createContainer(config, { onListenerError: (error) => { logListenerError(error); } });
} catch (error) {
  console.error(`agent-os: cannot initialize database at ${config.dbPath}: ${String(error)}`);
  process.exit(1);
}

// Safety net: however the process ends (deadline, uncaught error, a shutdown that did not finish), no runtime
// process group of this backend is left running.
process.on("exit", () => {
  container.killAllSync();
});

const app = buildApp({ port, logger: true, container });
logListenerError = (error) => { app.log.error({ err: error }, "event listener failed"); };
app.log.info({ dataDir: config.dataDir, schemaVersion: container.schemaVersion }, "persistence ready");
app.log.info(container.projectRevalidation, "project workspaces revalidated");
app.log.info({ runtimesNeedingReprobe: container.runtimesNeedingReprobe }, "runtimes are checked only on request");
app.log.info({ sessionsFailedAfterRestart: container.sessions.recoveredSessions }, "unsettled sessions settled");

let closing = false;
function shutdown(): void {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
  // Stop the processes in parallel with closing the HTTP server, so a long request cannot keep a session running;
  // close SQLite only after both have finished.
  void Promise.allSettled([app.close(), container.stopProcesses()]).then((results) => {
    for (const result of results) {
      if (result.status === "rejected") app.log.error(result.reason, "error during shutdown");
    }
    container.close();
    process.exit(results.every((result) => result.status === "fulfilled") ? 0 : 1);
  });
}

// SIGTERM never fires on Windows; Ctrl+C arrives as SIGINT there.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, shutdown);

try {
  await app.listen({ host, port });
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  const reason = code === "EADDRINUSE" ? `port ${port} is already in use` : String(error);
  console.error(`agent-os: cannot listen on ${host}:${port}: ${reason}`);
  container.close();
  process.exit(1);
}
