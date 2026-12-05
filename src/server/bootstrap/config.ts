export const LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4317;

export type Config = { host: typeof LOOPBACK_HOST; port: number };

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const raw = env["AGENT_OS_PORT"];
  if (raw === undefined || raw === "") return { host: LOOPBACK_HOST, port: DEFAULT_PORT };
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`AGENT_OS_PORT must be an integer between 1 and 65535, got "${raw}"`);
  }
  return { host: LOOPBACK_HOST, port };
}
