import type {
  CapabilityReport,
  RuntimeDescriptor,
  RuntimeKind,
  RuntimeOutputEvent,
  RuntimeProbe,
  RuntimeSessionHandle,
  RuntimeStopResult,
  StartSessionInput,
  StopSessionInput,
} from "../../../shared/contracts/index.js";
import type { CliProbeFacts, ExecutionOutcome } from "../../domain/runtime/lifecycle.js";

type RuntimeId = string;

/**
 * Shared runtime contract (docs/design/contracts.md). MOD-01 owns discover/probe/getCapabilities;
 * MOD-05 owns startSession/streamOutput/stopSession. The session half is declared here only so the
 * signature exists in one place; no adapter in MOD-01 implements it and nothing calls it yet.
 */
export interface RuntimeAdapter {
  discover(): Promise<RuntimeDescriptor[]>;
  probe(runtimeId: RuntimeId): Promise<RuntimeProbe>;
  getCapabilities(runtimeId: RuntimeId): Promise<CapabilityReport>;
  startSession(input: StartSessionInput): Promise<RuntimeSessionHandle>;
  streamOutput(handle: RuntimeSessionHandle): AsyncIterable<RuntimeOutputEvent>;
  stopSession(input: StopSessionInput): Promise<RuntimeStopResult>;
}

export type DiscoveryHit = {
  executablePath?: string;
  /** Windows: only a .cmd/.bat shim was found. */
  shimFound?: boolean;
};

/** `expectedIdentity`: the file must still have this `dev:ino:size:mtimeNs` right before it is run (else the run fails). */
export type ExecutableRunOptions = { expectedIdentity?: string };

export type VersionReading = { execution: ExecutionOutcome; version?: string };

/**
 * What the MOD-01 use cases need from one runtime CLI. Identity-free (the use cases own runtimeId
 * and persistence) and inspection-only: every command it runs has arguments fixed by its own code.
 * MOD-05 builds its full RuntimeAdapter on the same executable path; this port stays read-only.
 */
export interface RuntimeCliAdapter {
  readonly kind: RuntimeKind;
  discover(): Promise<DiscoveryHit>;
  readVersion(executablePath: string, options?: ExecutableRunOptions): Promise<VersionReading>;
  probe(executablePath: string, options?: ExecutableRunOptions): Promise<CliProbeFacts>;
}

export type RuntimeCliAdapters = Readonly<Record<RuntimeKind, RuntimeCliAdapter>>;
