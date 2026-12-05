import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RuntimeKind } from "../../../shared/contracts/index.js";
import type {
  DiscoveryHit,
  ExecutableRunOptions,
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
  /**
   * Directory the fixed commands run in. Default: a private (0700) directory created under the OS temp
   * directory for each probe and removed afterwards, so project settings are not picked up and nothing
   * shared is used as a working directory.
   */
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

const SCRATCH_PREFIX = "agent-os-probe-";

/** Runs `body` in a fresh private directory (mode 0700) that is removed afterwards. */
async function inScratchDirectory<T>(fixed: string | undefined, body: (cwd: string) => Promise<T>): Promise<T> {
  if (fixed !== undefined) return body(fixed);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), SCRATCH_PREFIX));
  try {
    return await body(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Shared skeleton of the per-CLI adapters: PATH scan, `--version`, optional auth check. */
export function createCliAdapter(spec: CliAdapterSpec, deps: CliAdapterDeps = {}): RuntimeCliAdapter {
  const run = deps.run ?? ((command) => runFixedCommand(command));
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const files = deps.files ?? nodeExecutableFs;
  const clock = deps.clock ?? Date.now;
  const childEnv = minimalEnv(env, platform);

  const runFixed = (file: string, cwd: string, options: ExecutableRunOptions) => (args: readonly string[]) =>
    run({
      file,
      args,
      timeoutMs: PROBE_TIMEOUT_MS,
      maxBytes: PROBE_MAX_BYTES,
      env: childEnv,
      cwd,
      ...(options.expectedIdentity === undefined ? {} : { expectedIdentity: options.expectedIdentity }),
    });

  const readVersionIn = async (
    executablePath: string,
    cwd: string,
    options: ExecutableRunOptions,
  ): Promise<VersionReading> => {
    const result = await runFixed(executablePath, cwd, options)(spec.versionArgs);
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
    readVersion: (executablePath, options = {}) =>
      inScratchDirectory(deps.cwd, (cwd) => readVersionIn(executablePath, cwd, options)),
    probe: (executablePath, options = {}): Promise<CliProbeFacts> =>
      inScratchDirectory(deps.cwd, async (cwd): Promise<CliProbeFacts> => {
        const reading = await readVersionIn(executablePath, cwd, options);
        if (reading.execution !== "ok") {
          return { execution: reading.execution, authentication: "unknown", authenticationCheck: "not_supported" };
        }
        const auth =
          spec.readAuthentication === undefined
            ? ({ authentication: "unknown", authenticationCheck: "not_supported" } as const)
            : await spec.readAuthentication(runFixed(executablePath, cwd, options), clock());
        return {
          execution: "ok",
          ...(reading.version === undefined ? {} : { version: reading.version }),
          ...auth,
        };
      }),
  };
}
