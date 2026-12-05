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
  checkPathPolicy,
  pathKeyOf,
  RUNTIME_DISPLAY_NAMES,
  SHIM_NEXT_ACTION,
} from "../../domain/runtime/executablePolicy.js";
import {
  deriveProbeBase,
  resolveLifecycle,
  type ProbeObservation,
} from "../../domain/runtime/lifecycle.js";
import {
  findPlaceholder,
  findRuntime,
  findRuntimeByPath,
  hasRuntimeWithPath,
  latestCapabilities,
  type StoredRuntime,
} from "../../infrastructure/sqlite/runtimeRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import type { DiscoveryHit, VersionReading } from "./adapter.js";
import { validateExecutable } from "./pathCheck.js";
import type { RuntimeModuleDeps } from "./ports.js";
import { commitRuntimeChange, reasonToMessage, runtimeFailure, toDescriptor } from "./runtimeSupport.js";

type DiscoveryObservation = {
  kind: RuntimeKind;
  observedAt: string;
  hit: DiscoveryHit;
  /** Only read for a hit; normalized path of the executable that was asked. */
  executablePath?: string;
  version?: VersionReading;
};

type ProbePrepared =
  | { target: "missing" }
  | { target: "runtime"; executablePath: string | null; observedAt: string; observation: ProbeObservation };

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
          const policy = checkPathPolicy(kind, hit.executablePath, deps.platform);
          if (!policy.ok) return { kind, observedAt: nowIso(), hit: {} };
          const version = await adapter.readVersion(policy.normalizedPath);
          return { kind, observedAt: nowIso(), hit, executablePath: policy.normalizedPath, version };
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
          const keepsState = existing !== undefined;
          const after = {
            runtimeId: reused?.runtimeId ?? randomUUID(),
            kind,
            name: RUNTIME_DISPLAY_NAMES[kind],
            executablePath: observation.executablePath,
            pathKey,
            installedVersion: version ?? (keepsState ? existing.installedVersion : null),
            lifecycle: keepsState ? existing.lifecycle : ("discovered" as const),
            source: keepsState ? existing.source : ("discovered" as const),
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
      const keepsState = existing !== undefined;
      const after = {
        runtimeId: reused?.runtimeId ?? randomUUID(),
        kind,
        name: RUNTIME_DISPLAY_NAMES[kind],
        executablePath: checked.normalizedPath,
        pathKey: checked.pathKey,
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
      const cli = await deps.adapters[runtime.kind].probe(checked.normalizedPath);
      return {
        target: "runtime",
        executablePath: runtime.executablePath,
        observedAt: nowIso(),
        observation: { cli },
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
      const { observation } = prepared;
      const base = deriveProbeBase(runtime.source, observation);
      const resolved = resolveLifecycle(base, latestCapabilities(tx.db, runtime.runtimeId).states);
      const ran = observation.cli?.execution === "ok";
      const stored = commitRuntimeChange(tx, ctx, {
        before: runtime,
        after: {
          ...runtime,
          installedVersion: ran ? (observation.cli?.version ?? null) : runtime.installedVersion,
          lifecycle: resolved.lifecycle,
          authenticationState: base.authenticationState,
          probeState: base.state,
          reason: resolved.reason ?? null,
          checkedAt: prepared.observedAt,
        },
        checkType: "probe",
        eventType: RUNTIME_EVENT_TYPES.probed,
        eventPayload: {
          lifecycle: resolved.lifecycle,
          authenticationState: base.authenticationState,
          ...(ran && observation.cli?.version !== undefined ? { installedVersion: observation.cli.version } : {}),
          ...(resolved.reason === undefined ? {} : { reasonCode: resolved.reason.code }),
        },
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
  return [createDiscoverCommand(deps), createRegisterCommand(deps), createProbeCommand(deps)];
}

