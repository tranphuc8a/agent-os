import {
  CAPABILITY_NAMES,
  RUNTIME_ERROR_CODES,
  type AuthenticationState,
  type CapabilityName,
  type CapabilityState,
  type RuntimeLifecycle,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";

export type CapabilityStates = Record<CapabilityName, CapabilityState>;

export const ALL_UNKNOWN: Readonly<CapabilityStates> = { start: "unknown", output: "unknown", stop: "unknown" };

/** Result of running the runtime's fixed `--version` command. */
export type ExecutionOutcome = "ok" | "not_found" | "denied" | "failed";

/** What an adapter learned from the executable (no verdict: the lifecycle rules decide). */
export type CliProbeFacts = {
  execution: ExecutionOutcome;
  /** Only set when the CLI printed a version this adapter could parse. */
  version?: string;
  authentication: AuthenticationState;
  /** `failed`: the auth command errored or timed out; `not_supported`: this adapter has no auth check. */
  authenticationCheck: "ok" | "failed" | "not_supported";
};

export type ProbeObservation = {
  /** Set when the path failed the policy / filesystem checks, so nothing was run. */
  pathProblem?: RuntimeReason;
  cli?: CliProbeFacts;
};

/** Outcome of the probe on its own, before capability evidence is considered. */
export type ProbeBase =
  | { state: "authenticated"; authenticationState: AuthenticationState }
  | { state: Exclude<RuntimeLifecycle, "ready" | "unready">; authenticationState: AuthenticationState; reason: RuntimeReason };

const REPROBE = "Run the check again; if it keeps failing, verify the runtime in a terminal.";

function notInstalled(source: "discovered" | "manual"): { state: "not_installed" | "error"; reason: RuntimeReason } {
  if (source === "discovered") {
    return {
      state: "not_installed",
      reason: {
        code: RUNTIME_ERROR_CODES.notInstalled,
        message: "The runtime executable was not found.",
        nextAction: "Install the runtime yourself, then discover again or register its path.",
      },
    };
  }
  return {
    state: "error",
    reason: {
      code: RUNTIME_ERROR_CODES.pathNotFound,
      message: "The registered executable path no longer exists.",
      nextAction: "Check the path, or register the correct one.",
    },
  };
}

/**
 * Lifecycle after one probe, never inferred from names or paths:
 * path/execution problem -> not_installed | error; login missing/expired -> authentication_required;
 * login unverifiable -> unknown; login valid -> "authenticated" (ready/unready then needs capability evidence).
 */
export function deriveProbeBase(source: "discovered" | "manual", observation: ProbeObservation): ProbeBase {
  const unknownAuth: AuthenticationState = "unknown";
  if (observation.pathProblem !== undefined) {
    if (observation.pathProblem.code === RUNTIME_ERROR_CODES.pathNotFound) {
      return { ...notInstalled(source), authenticationState: unknownAuth };
    }
    return { state: "error", reason: observation.pathProblem, authenticationState: unknownAuth };
  }
  const cli = observation.cli;
  if (cli === undefined || cli.execution === "failed") {
    return {
      state: "error",
      authenticationState: unknownAuth,
      reason: {
        code: RUNTIME_ERROR_CODES.probeFailed,
        message: "The runtime did not answer its version check.",
        nextAction: REPROBE,
      },
    };
  }
  if (cli.execution === "not_found") return { ...notInstalled(source), authenticationState: unknownAuth };
  if (cli.execution === "denied") {
    return {
      state: "error",
      authenticationState: unknownAuth,
      reason: {
        code: RUNTIME_ERROR_CODES.accessDenied,
        message: "The runtime executable could not be run (permission denied).",
        nextAction: "Fix the file permissions, or register another executable.",
      },
    };
  }
  switch (cli.authentication) {
    case "valid":
      return { state: "authenticated", authenticationState: "valid" };
    case "required":
    case "expired":
      return {
        state: "authentication_required",
        authenticationState: cli.authentication,
        reason: {
          code: RUNTIME_ERROR_CODES.authRequired,
          message:
            cli.authentication === "expired" ? "The runtime login has expired." : "The runtime is not logged in.",
          nextAction: "Log in with the runtime's own CLI, then check again.",
        },
      };
    case "unknown":
      return cli.authenticationCheck === "failed"
        ? {
            state: "unknown",
            authenticationState: unknownAuth,
            reason: {
              code: RUNTIME_ERROR_CODES.probeFailed,
              message: "The login state could not be read.",
              nextAction: REPROBE,
            },
          }
        : {
            state: "unknown",
            authenticationState: unknownAuth,
            reason: {
              code: RUNTIME_ERROR_CODES.capabilityUnknown,
              message: "This runtime's login and capabilities are not verified yet.",
              nextAction: "Capabilities become known only after a verified run.",
            },
          };
  }
}

export type LifecycleResolution = { lifecycle: RuntimeLifecycle; reason?: RuntimeReason };

/**
 * `ready` only when the last probe found a valid login AND start, output and stop are all
 * `supported` (their verified evidence is enforced when the evidence is recorded). Anything else
 * stays `unready` with the missing capabilities named.
 */
export function resolveLifecycle(base: ProbeBase, capabilities: CapabilityStates): LifecycleResolution {
  if (base.state !== "authenticated") return { lifecycle: base.state, reason: base.reason };
  const unsupported = CAPABILITY_NAMES.filter((name) => capabilities[name] === "unsupported");
  if (unsupported.length > 0) {
    return {
      lifecycle: "unready",
      reason: {
        code: RUNTIME_ERROR_CODES.capabilityUnsupported,
        message: `Verified as unsupported: ${unsupported.join(", ")}.`,
        nextAction: "Use another runtime for work that needs these capabilities.",
      },
    };
  }
  const unknown = CAPABILITY_NAMES.filter((name) => capabilities[name] !== "supported");
  if (unknown.length > 0) {
    return {
      lifecycle: "unready",
      reason: {
        code: RUNTIME_ERROR_CODES.capabilityUnknown,
        message: `No verified evidence yet for: ${unknown.join(", ")}.`,
        nextAction: "A verified run of the runtime is needed before it can be used.",
      },
    };
  }
  return { lifecycle: "ready" };
}
