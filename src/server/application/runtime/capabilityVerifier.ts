import type { CapabilityName } from "../../../shared/contracts/index.js";

/** What the verifier saw for one capability: only `observed: true` may become a `supported` evidence record. */
export type CapabilityObservation =
  | { observed: true; observedAt: string; note: string }
  | { observed: false };

export type VerificationObservation = {
  capabilities: Readonly<Record<CapabilityName, CapabilityObservation>>;
  /** `total_cost_usd` the runtime reported for the verification session, when it reported one. */
  costUsd?: number;
};

/**
 * Runs one minimal real session of a runtime in a throw-away directory and reports what the backend
 * itself observed. It never throws for an expected failure (a capability it could not see is simply
 * `observed: false`), never writes state and never produces an `unsupported` verdict.
 */
export interface CapabilityVerifier {
  /**
   * `executablePath` is the registered (canonical) path; the verifier re-validates it and spawns the file it
   * resolves to. `expectedIdentity` pins that file (`dev:ino:size:mtimeNs`): a different file is not run.
   */
  verify(input: { executablePath: string; expectedIdentity: string }): Promise<VerificationObservation>;
  /** Stops a verification that is still running (backend shutdown). Must not throw. */
  shutdown?(): Promise<void>;
  /** SIGKILL of whatever it still runs; synchronous last resort for `process.on("exit")`. Must not throw. */
  killAllSync?(): void;
}

export const NOT_OBSERVED: VerificationObservation = {
  capabilities: { start: { observed: false }, output: { observed: false }, stop: { observed: false } },
};
