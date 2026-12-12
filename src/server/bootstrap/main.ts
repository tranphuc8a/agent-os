import { describeSchedulerError } from "../application/orchestration/index.js";
import { buildApp } from "../http/app.js";
import { loadConfig } from "./config.js";
import { createContainer, type Container } from "./container.js";
import { acquireInstance, StartupRefusedError } from "./instanceGuard.js";

/**
 * Total time a shutdown may take before the process exits anyway: the supervisor waits up to 5 s for its
 * stops, and a live session is stopped with SIGTERM + 1.5 s + SIGKILL + 3 s of verification (4.5 s), both at the
 * same time as `app.close()`. Whatever is still alive at the deadline is SIGKILLed by the exit handler below.
 */
const SHUTDOWN_DEADLINE_MS = 8000;

// Startup order: config -> take the data directory and check the port (a second backend stops here, before anything
// is read or written) -> open DB -> migrations -> session and orchestration recovery -> build app -> listen.
const config = loadConfig(process.env);
const { host, port } = config;

let instance: Awaited<ReturnType<typeof acquireInstance>>;
try {
  instance = await acquireInstance(config);
} catch (error) {
  console.error(error instanceof StartupRefusedError ? `agent-os: ${error.message}` : `agent-os: cannot start: ${String(error)}`);
  process.exit(1);
}

// The logger belongs to the app, which is built after the container; bind it late.
let logListenerError: (error: unknown) => void = (error) => {
  console.error(`agent-os: event listener failed: ${String(error)}`);
};

// The scheduler's failures go to the same logger, reduced to names, codes and the run id (never a message or a path).
let logSchedulerError: (error: unknown, context?: { runId?: string }) => void = (error, context) => {
  console.error(`agent-os: scheduler step failed: ${JSON.stringify(describeSchedulerError(error, context))}`);
};

let container: Container;
try {
  container = createContainer(config, {
    onListenerError: (error) => { logListenerError(error); },
    orchestration: { onError: (error, context) => { logSchedulerError(error, context); } },
  });
} catch (error) {
  console.error(`agent-os: cannot initialize database at ${config.dbPath}: ${String(error)}`);
  instance.release();
  process.exit(1);
}

// Safety net: however the process ends (deadline, uncaught error, a shutdown that did not finish), no runtime
// process group of this backend is left running.
process.on("exit", () => {
  container.killAllSync();
});

const app = buildApp({ port, logger: true, container });
logListenerError = (error) => { app.log.error({ err: error }, "event listener failed"); };
logSchedulerError = (error, context) => { app.log.error(describeSchedulerError(error, context), "scheduler step failed"); };
app.log.info({ dataDir: config.dataDir, schemaVersion: container.schemaVersion }, "persistence ready");
app.log.info(container.projectRevalidation, "project workspaces revalidated");
app.log.info({ runtimesNeedingReprobe: container.runtimesNeedingReprobe }, "runtimes are checked only on request");
app.log.info({ sessionsFailedAfterRestart: container.sessions.recoveredSessions }, "unsettled sessions settled");
app.log.info({ ...container.orchestration.recovery }, "orchestration recovery after start");
if (container.orchestration.recovery?.complete === false) {
  app.log.error("orchestration recovery could not read the stored runs: the scheduler stays off (nothing is dispatched) until the next start");
}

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
    instance.release();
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
  instance.release();
  process.exit(1);
}
