import os from "node:os";
import type { RuntimeKind } from "../../../shared/contracts/index.js";
import type {
  DiscoveryHit,
  RuntimeCliAdapter,
  VersionReading,
} from "../../application/runtime/adapter.js";
import type { CliProbeFacts } from "../../domain/runtime/lifecycle.js";
import { nodeExecutableFs, type ExecutableFs } from "../filesystem/executableInspector.js";
import { minimalEnv } from "./minimalEnv.js";
import { pathEnvOf, scanPath } from "./pathScan.js";
import {
  PROBE_MAX_BYTES,
  PROBE_TIMEOUT_MS,
  runFixedCommand,
  type FixedCommandResult,
  type RunFixedCommand,
} from "./runFixedCommand.js";

export type CliAdapterDeps = {
  run?: RunFixedCommand;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  files?: ExecutableFs;
  clock?: () => number;
  /** Directory the fixed commands run in; a neutral one so project settings are not picked up. */
  cwd?: string;
};

export type CliAdapterSpec = {
  kind: RuntimeKind;
  versionArgs: readonly string[];
  /** Strict adapters treat an unparsable version as a failed probe; lenient ones leave the version unknown. */
  parseVersion(stdout: string): string | undefined;
  strictVersion: boolean;
  /** Adapters with no verified login check leave this out: authentication stays unknown. */
  readAuthentication?(
    run: (args: readonly string[]) => Promise<FixedCommandResult>,
    nowMs: number,
  ): Promise<Pick<CliProbeFacts, "authentication" | "authenticationCheck">>;
};

function executionOf(result: FixedCommandResult): VersionReading["execution"] {
  if (result.status === "spawn_error") {
    if (result.code === "ENOENT" || result.code === "ENOTDIR") return "not_found";
    if (result.code === "EACCES" || result.code === "EPERM") return "denied";
    return "failed";
  }
  return result.status === "exited" && result.exitCode === 0 ? "ok" : "failed";
}

/** Shared skeleton of the per-CLI adapters: PATH scan, `--version`, optional auth check. */
export function createCliAdapter(spec: CliAdapterSpec, deps: CliAdapterDeps = {}): RuntimeCliAdapter {
  const run = deps.run ?? ((command) => runFixedCommand(command));
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const files = deps.files ?? nodeExecutableFs;
  const clock = deps.clock ?? Date.now;
  const cwd = deps.cwd ?? os.tmpdir();
  const childEnv = minimalEnv(env, platform);

  const runFixed = (file: string) => (args: readonly string[]) =>
    run({ file, args, timeoutMs: PROBE_TIMEOUT_MS, maxBytes: PROBE_MAX_BYTES, env: childEnv, cwd });

  const readVersion = async (executablePath: string): Promise<VersionReading> => {
    const result = await runFixed(executablePath)(spec.versionArgs);
    const execution = executionOf(result);
    if (execution !== "ok" || result.status !== "exited") return { execution };
    const version = spec.parseVersion(result.stdout);
    if (version === undefined && spec.strictVersion) return { execution: "failed" };
    return version === undefined ? { execution } : { execution, version };
  };

  return {
    kind: spec.kind,
    discover: (): Promise<DiscoveryHit> => {
      const scan = scanPath(spec.kind, pathEnvOf(env, platform), platform, files);
      return Promise.resolve({
        ...(scan.executablePath === undefined ? {} : { executablePath: scan.executablePath }),
        ...(scan.shimFound === true ? { shimFound: true } : {}),
      });
    },
    readVersion,
    probe: async (executablePath): Promise<CliProbeFacts> => {
      const reading = await readVersion(executablePath);
      if (reading.execution !== "ok") {
        return { execution: reading.execution, authentication: "unknown", authenticationCheck: "not_supported" };
      }
      const auth =
        spec.readAuthentication === undefined
          ? ({ authentication: "unknown", authenticationCheck: "not_supported" } as const)
          : await spec.readAuthentication(runFixed(executablePath), clock());
      return {
        execution: "ok",
        ...(reading.version === undefined ? {} : { version: reading.version }),
        ...auth,
      };
    },
  };
}
