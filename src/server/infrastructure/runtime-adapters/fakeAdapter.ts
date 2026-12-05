import type { RuntimeKind } from "../../../shared/contracts/index.js";
import type {
  DiscoveryHit,
  RuntimeCliAdapter,
  RuntimeCliAdapters,
  VersionReading,
} from "../../application/runtime/adapter.js";
import type { CliProbeFacts } from "../../domain/runtime/lifecycle.js";

export type FakeScript = {
  discovery: DiscoveryHit;
  version: VersionReading;
  probe: CliProbeFacts;
};

export type FakeRuntimeAdapter = RuntimeCliAdapter & {
  script: FakeScript;
  calls: {
    discover: number;
    readVersion: string[];
    probe: string[];
    /** `expectedIdentity` given with each readVersion / probe call (undefined when none). */
    readVersionIdentity: (string | undefined)[];
    probeIdentity: (string | undefined)[];
  };
};

const NOT_INSTALLED: FakeScript = {
  discovery: {},
  version: { execution: "not_found" },
  probe: { execution: "not_found", authentication: "unknown", authenticationCheck: "not_supported" },
};

/** Scriptable adapter for tests: mutate `script` between calls; `calls` records what was asked. */
export function createFakeRuntimeAdapter(kind: RuntimeKind, script: Partial<FakeScript> = {}): FakeRuntimeAdapter {
  const fake: FakeRuntimeAdapter = {
    kind,
    script: { ...NOT_INSTALLED, ...script },
    calls: { discover: 0, readVersion: [], probe: [], readVersionIdentity: [], probeIdentity: [] },
    discover: () => {
      fake.calls.discover += 1;
      return Promise.resolve(fake.script.discovery);
    },
    readVersion: (executablePath, options) => {
      fake.calls.readVersion.push(executablePath);
      fake.calls.readVersionIdentity.push(options?.expectedIdentity);
      return Promise.resolve(fake.script.version);
    },
    probe: (executablePath, options) => {
      fake.calls.probe.push(executablePath);
      fake.calls.probeIdentity.push(options?.expectedIdentity);
      return Promise.resolve(fake.script.probe);
    },
  };
  return fake;
}

export function createFakeAdapters(
  scripts: Partial<Record<RuntimeKind, Partial<FakeScript>>> = {},
): RuntimeCliAdapters & Record<RuntimeKind, FakeRuntimeAdapter> {
  return {
    "claude-code": createFakeRuntimeAdapter("claude-code", scripts["claude-code"]),
    "gemini-cli": createFakeRuntimeAdapter("gemini-cli", scripts["gemini-cli"]),
    "antigravity-cli": createFakeRuntimeAdapter("antigravity-cli", scripts["antigravity-cli"]),
  };
}
