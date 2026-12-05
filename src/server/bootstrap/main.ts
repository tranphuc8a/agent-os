import { buildApp } from "../http/app.js";
import { loadConfig } from "./config.js";
import { createContainer, type Container } from "./container.js";

const SHUTDOWN_TIMEOUT_MS = 5000;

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
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  // Stop accepting work first, then close SQLite once in-flight requests have drained.
  app
    .close()
    .then(() => container.shutdown())
    .then(() => {
      process.exit(0);
    })
    .catch((error: unknown) => {
      app.log.error(error, "error during shutdown");
      container.close();
      process.exit(1);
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
