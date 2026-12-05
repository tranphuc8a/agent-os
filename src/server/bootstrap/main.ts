import { buildApp } from "../http/app.js";
import { loadConfig } from "./config.js";

const SHUTDOWN_TIMEOUT_MS = 5000;

const { host, port } = loadConfig(process.env);
const app = buildApp({ port, logger: true });

let closing = false;
function shutdown(): void {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  app.close().then(
    () => process.exit(0),
    (error: unknown) => {
      app.log.error(error, "error during shutdown");
      process.exit(1);
    },
  );
}

// SIGTERM never fires on Windows; Ctrl+C arrives as SIGINT there.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, shutdown);

try {
  await app.listen({ host, port });
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  const reason = code === "EADDRINUSE" ? `port ${port} is already in use` : String(error);
  console.error(`agent-os: cannot listen on ${host}:${port}: ${reason}`);
  process.exit(1);
}
