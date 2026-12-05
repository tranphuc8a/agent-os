import { randomUUID } from "node:crypto";
import {
  discoverRuntimesInputSchema,
  probeRuntimeInputSchema,
  RUNTIME_DISCOVER,
  RUNTIME_ERROR_CODES,
  RUNTIME_EVENT_TYPES,
  RUNTIME_KINDS,
  RUNTIME_PROBE,
  RUNTIME_REGISTER,
  registerRuntimeInputSchema,
  type RuntimeKind,
  type RuntimeList,
  type RuntimeProbe,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";
import {
  pathKeyOf,
  RUNTIME_DISPLAY_NAMES,
  SHIM_NEXT_ACTION,
} from "../../domain/runtime/executablePolicy.js";
import type { ProbeObservation } from "../../domain/runtime/lifecycle.js";
import {
  findPlaceholder,
  findRuntime,
  findRuntimeByPath,
  hasRuntimeWithPath,
  type StoredRuntime,
} from "../../infrastructure/sqlite/runtimeRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import type { DiscoveryHit, VersionReading } from "./adapter.js";
import { createVerifyCapabilitiesCommand } from "./capabilityVerification.js";
import { dropEvidenceOfChangedExecutable } from "./executableChange.js";
import { validateExecutable } from "./pathCheck.js";
import type { RuntimeModuleDeps } from "./ports.js";
import { applyProbeObservation } from "./probeApplication.js";
import { commitRuntimeChange, reasonToMessage, runtimeFailure, toDescriptor } from "./runtimeSupport.js";

type DiscoveryObservation = {
  kind: RuntimeKind;
  observedAt: string;
  hit: DiscoveryHit;
  /** Only read for a hit; canonical path of the executable that was asked. */
  executablePath?: string;
  /** Identity of the file the version was read from; pinned with the row. */
  identity?: string;
  version?: VersionReading;
};

type ProbePrepared =
  | { target: "missing" }
  | {
      target: "runtime";
      executablePath: string | null;
      observedAt: string;
      observation: ProbeObservation;
      /** Identity of the file that was probed; pinned when the probe ran. */
      identity?: string;
    };

const NOT_INSTALLED: RuntimeReason = {
  code: RUNTIME_ERROR_CODES.notInstalled,
  message: "The runtime executable was not found on PATH.",
  nextAction: "Install the runtime yourself, then discover again or register its path.",
};

const SHIM_ONLY: RuntimeReason = {
  code: RUNTIME_ERROR_CODES.shimUnsupported,
  message: "Only a .cmd/.bat shim was found; it cannot be run without a shell.",
  nextAction: SHIM_NEXT_ACTION,
};

const nowIso = (): string => new Date().toISOString();

function createDiscoverCommand(deps: RuntimeModuleDeps): Command {
  return defineCommand({
    name: RUNTIME_DISCOVER,
    payloadSchema: discoverRuntimesInputSchema,
    prepare: async (payload): Promise<DiscoveryObservation[]> => {
      const kinds = payload.kinds ?? RUNTIME_KINDS;
      const unique = RUNTIME_KINDS.filter((kind) => kinds.includes(kind));
      return Promise.all(
        unique.map(async (kind): Promise<DiscoveryObservation> => {
          const adapter = deps.adapters[kind];
          const hit = await adapter.discover();
          if (hit.executablePath === undefined) return { kind, observedAt: nowIso(), hit };
          const checked = validateExecutable(kind, hit.executablePath, deps);
          if (!checked.ok) return { kind, observedAt: nowIso(), hit: {} };
          const version = await adapter.readVersion(checked.realPath, { expectedIdentity: checked.identity });
          return {
            kind,
            observedAt: nowIso(),
            hit,
            executablePath: checked.normalizedPath,
            identity: checked.identity,
            version,
          };
        }),
      );
    },
    handler: (tx, _payload, ctx, observations): CommandOutcome<RuntimeList> => {
      const runtimes: StoredRuntime[] = [];
      for (const observation of observations) {
        const { kind, observedAt } = observation;
        if (observation.executablePath !== undefined) {
          const pathKey = pathKeyOf(observation.executablePath, deps.platform);
          const existing = findRuntimeByPath(tx.db, kind, pathKey);
          const reused = existing ?? findPlaceholder(tx.db, kind);
          const version = observation.version?.execution === "ok" ? observation.version.version : undefined;
          const identity = observation.identity ?? null;
          const keepsState = existing !== undefined && existing.executableIdentity === identity;
          if (existing !== undefined && identity !== null) dropEvidenceOfChangedExecutable(tx, ctx, existing, identity);
          const after = {
            runtimeId: reused?.runtimeId ?? randomUUID(),
            kind,
            name: RUNTIME_DISPLAY_NAMES[kind],
            executablePath: observation.executablePath,
            pathKey,
            executableIdentity: identity,
            installedVersion: version ?? (keepsState ? existing.installedVersion : null),
            lifecycle: keepsState
              ? existing.lifecycle
              : existing?.source === "manual"
                ? ("registered" as const)
                : ("discovered" as const),
            source: existing !== undefined ? existing.source : ("discovered" as const),
            authenticationState: keepsState ? existing.authenticationState : ("unknown" as const),
            probeState: keepsState ? existing.probeState : null,
            reason: keepsState ? existing.reason : null,
            checkedAt: observedAt,
            createdAt: reused?.createdAt ?? ctx.now(),
          };
          runtimes.push(
            commitRuntimeChange(tx, ctx, {
              before: reused,
              after,
              checkType: "discover",
              eventType: RUNTIME_EVENT_TYPES.discovered,
              eventPayload: {
                kind,
                lifecycle: after.lifecycle,
                executablePath: after.executablePath,
                ...(after.installedVersion === null ? {} : { installedVersion: after.installedVersion }),
                created: existing === undefined,
              },
            }),
          );
          continue;
        }
        // Nothing on PATH. A runtime the user registered by path is not "not installed" because of that.
        if (hasRuntimeWithPath(tx.db, kind)) continue;
        const placeholder = findPlaceholder(tx.db, kind);
        const reason = observation.hit.shimFound === true ? SHIM_ONLY : NOT_INSTALLED;
        runtimes.push(
          commitRuntimeChange(tx, ctx, {
            before: placeholder,
            after: {
              runtimeId: placeholder?.runtimeId ?? randomUUID(),
              kind,
              name: RUNTIME_DISPLAY_NAMES[kind],
              executablePath: null,
              pathKey: null,
              executableIdentity: null,
              installedVersion: null,
              lifecycle: "not_installed",
              source: "discovered",
              authenticationState: "unknown",
              probeState: null,
              reason,
              checkedAt: observedAt,
              createdAt: placeholder?.createdAt ?? ctx.now(),
            },
            checkType: "discover",
            eventType: RUNTIME_EVENT_TYPES.discovered,
            eventPayload: { kind, lifecycle: "not_installed", reasonCode: reason.code, created: placeholder === undefined },
          }),
        );
      }
      const data: RuntimeList = { runtimes: runtimes.map(toDescriptor) };
      return runtimes.length === 0 ? { data, evidence: [] } : { data };
    },
  });
}

function createRegisterCommand(deps: RuntimeModuleDeps): Command {
  return defineCommand({
    name: RUNTIME_REGISTER,
    payloadSchema: registerRuntimeInputSchema,
    handler: (tx, payload, ctx) => {
      const { kind } = payload;
      const checked = validateExecutable(kind, payload.executablePath, deps);
      if (!checked.ok) return runtimeFailure(checked.reason.code, reasonToMessage(checked.reason));
      const existing = findRuntimeByPath(tx.db, kind, checked.pathKey);
      const reused = existing ?? findPlaceholder(tx.db, kind);
      // The same file keeps what was learned about it; a different (or never pinned) file starts over and must be probed.
      const keepsState = existing !== undefined && existing.executableIdentity === checked.identity;
      if (existing !== undefined) dropEvidenceOfChangedExecutable(tx, ctx, existing, checked.identity);
      const after = {
        runtimeId: reused?.runtimeId ?? randomUUID(),
        kind,
        name: RUNTIME_DISPLAY_NAMES[kind],
        executablePath: checked.normalizedPath,
        pathKey: checked.pathKey,
        executableIdentity: checked.identity,
        installedVersion: keepsState ? existing.installedVersion : null,
        lifecycle: keepsState ? existing.lifecycle : ("registered" as const),
        source: "manual" as const,
        authenticationState: keepsState ? existing.authenticationState : ("unknown" as const),
        probeState: keepsState ? existing.probeState : null,
        reason: keepsState ? existing.reason : null,
        checkedAt: ctx.now(),
        createdAt: reused?.createdAt ?? ctx.now(),
      };
      const stored = commitRuntimeChange(tx, ctx, {
        before: reused,
        after,
        checkType: "register",
        eventType: RUNTIME_EVENT_TYPES.registered,
        eventPayload: {
          kind,
          lifecycle: after.lifecycle,
          executablePath: after.executablePath,
          created: existing === undefined,
        },
      });
      return { data: toDescriptor(stored) };
    },
  });
}

function createProbeCommand(deps: RuntimeModuleDeps): Command {
  return defineCommand({
    name: RUNTIME_PROBE,
    payloadSchema: probeRuntimeInputSchema,
    prepare: async (payload, context): Promise<ProbePrepared> => {
      const runtime = findRuntime(context.db, payload.runtimeId);
      if (runtime === undefined) return { target: "missing" };
      const observedAt = nowIso();
      if (runtime.executablePath === null) {
        return {
          target: "runtime",
          executablePath: null,
          observedAt,
          observation: { pathProblem: { code: RUNTIME_ERROR_CODES.pathNotFound, message: NOT_INSTALLED.message } },
        };
      }
      const checked = validateExecutable(runtime.kind, runtime.executablePath, deps);
      if (!checked.ok) {
        return {
          target: "runtime",
          executablePath: runtime.executablePath,
          observedAt,
          observation: { pathProblem: checked.reason },
        };
      }
      const cli = await deps.adapters[runtime.kind].probe(checked.realPath, { expectedIdentity: checked.identity });
      return {
        target: "runtime",
        executablePath: runtime.executablePath,
        observedAt: nowIso(),
        observation: { cli },
        identity: checked.identity,
      };
    },
    handler: (tx, payload, ctx, prepared): CommandOutcome<RuntimeProbe> => {
      const runtime = findRuntime(tx.db, payload.runtimeId);
      if (prepared.target === "missing" || runtime === undefined) {
        return runtimeFailure(RUNTIME_ERROR_CODES.notFound, "Runtime not found", payload.runtimeId);
      }
      if (prepared.executablePath !== runtime.executablePath) {
        return runtimeFailure(
          RUNTIME_ERROR_CODES.eventConflict,
          "The runtime changed while it was being checked; run the check again.",
          runtime.runtimeId,
          true,
        );
      }
      const { stored } = applyProbeObservation(tx, ctx, runtime, prepared.observation, prepared.observedAt, {
        identity: prepared.identity,
      });
      const descriptor = toDescriptor(stored);
      const data: RuntimeProbe = {
        runtimeId: descriptor.runtimeId,
        lifecycle: descriptor.lifecycle,
        ...(descriptor.executablePath === undefined ? {} : { executablePath: descriptor.executablePath }),
        ...(descriptor.installedVersion === undefined ? {} : { installedVersion: descriptor.installedVersion }),
        authenticationState: stored.authenticationState,
        checkedAt: descriptor.checkedAt,
        ...(descriptor.reason === undefined ? {} : { reason: descriptor.reason }),
        evidence: descriptor.evidence,
      };
      return { data };
    },
  });
}

/** The only browser-reachable MOD-01 commands. recordCapabilityEvidence is NOT among them. */
export function createRuntimeCommands(deps: RuntimeModuleDeps): Command[] {
  return [
    createDiscoverCommand(deps),
    createRegisterCommand(deps),
    createProbeCommand(deps),
    createVerifyCapabilitiesCommand(deps),
  ];
}

