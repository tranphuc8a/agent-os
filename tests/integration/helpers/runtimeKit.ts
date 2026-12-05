import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  apiResultSchema,
  capabilityReportSchema,
  runtimeDescriptorSchema,
  runtimeListSchema,
  runtimeProbeSchema,
  type ApiResult,
  type CapabilityName,
  type CapabilityState,
  type EvidenceRef,
} from "../../../src/shared/contracts/index.js";
import { recordCapabilityEvidence } from "../../../src/server/application/runtime/capabilityEvidence.js";
import type { RuntimeModuleDeps } from "../../../src/server/application/runtime/ports.js";
import { withTransaction } from "../../../src/server/application/unitOfWork.js";
import { nodeExecutableFs } from "../../../src/server/infrastructure/filesystem/executableInspector.js";
import { createFakeAdapters } from "../../../src/server/infrastructure/runtime-adapters/fakeAdapter.js";
import { isWindows } from "../../helpers/fsKit.js";
import { envelope } from "./agentsKit.js";
import type { Auth, Harness } from "./harness.js";

export const descriptorResult = apiResultSchema(runtimeDescriptorSchema);
export const listResult = apiResultSchema(runtimeListSchema);
export const probeResult = apiResultSchema(runtimeProbeSchema);
export const capabilityResult = apiResultSchema(capabilityReportSchema);

export function fakeRuntimeDeps(scripts: Parameters<typeof createFakeAdapters>[0] = {}) {
  const adapters = createFakeAdapters(scripts);
  const deps: RuntimeModuleDeps = { adapters, platform: process.platform, files: nodeExecutableFs };
  return { adapters, deps };
}

/** A real file the path checks accept: executable + allow-listed name (name.exe on Windows). */
export function makeExecutable(dir: string, name: string): string {
  const file = path.join(dir, isWindows ? `${name}.exe` : name);
  fs.writeFileSync(file, "#!/bin/sh\nexit 0\n");
  if (!isWindows) fs.chmodSync(file, 0o755);
  return file;
}

export async function run(h: Harness, auth: Auth, operation: string, payload: unknown, commandId?: string) {
  const res = await h.post(auth, operation, envelope(payload, commandId));
  return { status: res.statusCode, headers: res.headers, body: res.json<ApiResult<unknown>>() };
}

export async function registerRuntime(h: Harness, auth: Auth, kind: string, executablePath: string) {
  const res = await run(h, auth, "runtime.register", { kind, executablePath });
  const parsed = descriptorResult.parse(res.body);
  if (!parsed.ok) throw new Error(`register failed: ${parsed.error.code}`);
  return parsed.data;
}

export async function probeRuntime(h: Harness, auth: Auth, runtimeId: string) {
  const res = await run(h, auth, "runtime.probe", { runtimeId });
  const parsed = probeResult.parse(res.body);
  if (!parsed.ok) throw new Error(`probe failed: ${parsed.error.code}`);
  return parsed.data;
}

export const verified = (source = "test.prober"): EvidenceRef[] => [
  { source, occurredAt: new Date().toISOString(), status: "verified" },
];

export function record(
  h: Harness,
  runtimeId: string,
  capability: CapabilityName,
  state: CapabilityState,
  options: { evidence?: EvidenceRef[]; observedAt?: string } = {},
) {
  return withTransaction(h.container, (tx) =>
    recordCapabilityEvidence(
      tx,
      { now: () => new Date().toISOString(), correlationId: randomUUID() },
      {
        runtimeId,
        capability,
        state,
        observedAt: options.observedAt ?? new Date().toISOString(),
        evidence: options.evidence ?? (state === "unknown" ? [] : verified()),
      },
    ),
  );
}

export const CLAUDE_OK = {
  execution: "ok",
  version: "2.1.332",
  authentication: "valid",
  authenticationCheck: "ok",
} as const;
