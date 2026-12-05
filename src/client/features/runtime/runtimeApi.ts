import { z } from "zod";
import {
  RUNTIME_DISCOVER,
  RUNTIME_PROBE,
  RUNTIME_REGISTER,
  RUNTIME_VERIFY_CAPABILITIES,
  RUNTIMES_PATH,
  capabilityReportSchema,
  runtimeDescriptorSchema,
  runtimeListSchema,
  runtimeProbeSchema,
  runtimeVerificationSchema,
  type CapabilityReport,
  type RegisterRuntimeInput,
  type RuntimeDescriptor,
  type RuntimeList,
  type RuntimeProbe,
  type RuntimeVerification,
} from "../../../shared/contracts/index.js";
import { createApiClient, type ApiClient, type ApiClientError, type ClientResult } from "../../api/client.js";
import { RUNTIME_ERROR_MESSAGES } from "./runtimeView.js";

/** Discover and probe run the real CLI (each check may take up to ~10 s on the backend). */
export const COMMAND_TIMEOUT_MS = 60_000;
export const READ_TIMEOUT_MS = 10_000;
/** A real verification session may run up to ~100 s on the backend (hard limit), so the wait must be longer. */
export const VERIFY_TIMEOUT_MS = 130_000;

export type CommandIds = { commandId: string; correlationId: string };

export type CommandOutcome<T> = CommandIds & { result: ClientResult<T> };

export type CapabilityLoad =
  | { status: "ready"; report: CapabilityReport }
  | { status: "error"; error: ApiClientError };

export type RuntimeEntry = { runtime: RuntimeDescriptor; capabilities: CapabilityLoad };

export type RuntimeApi = {
  loadRuntimes(signal?: AbortSignal): Promise<ClientResult<RuntimeEntry[]>>;
  discover(ids?: CommandIds): Promise<CommandOutcome<RuntimeList>>;
  register(input: RegisterRuntimeInput, ids?: CommandIds): Promise<CommandOutcome<RuntimeDescriptor>>;
  probe(runtimeId: string, ids?: CommandIds): Promise<CommandOutcome<RuntimeProbe>>;
  /** Runs a real (paid) session; the payload always carries `acknowledgeCost: true`, so call it only after an explicit confirmation. */
  verifyCapabilities(runtimeId: string, ids?: CommandIds): Promise<CommandOutcome<RuntimeVerification>>;
};

export type RuntimeApiOptions = {
  randomUUID?: () => string;
  commandTimeoutMs?: number;
  verifyTimeoutMs?: number;
  readTimeoutMs?: number;
};

export const newCommandIds = (randomUUID: () => string = () => crypto.randomUUID()): CommandIds => ({
  commandId: randomUUID(),
  correlationId: randomUUID(),
});

/** Replaces the message of a known error code by its fixed Vietnamese text. */
export function localize<T>(result: ClientResult<T>): ClientResult<T> {
  if (result.ok) return result;
  const { code } = result.error;
  const fixed = code === undefined ? undefined : RUNTIME_ERROR_MESSAGES[code];
  return fixed === undefined ? result : { ok: false, error: { ...result.error, message: fixed } };
}

/**
 * MOD-01 API on top of the typed client. Reads are GETs of stored state; writes go through
 * POST /api/commands/:operation with caller-supplied (or fresh) ids. A command is never retried
 * here: a lost reply is reconciled by the caller re-sending the SAME ids.
 */
export function createRuntimeApi(client: ApiClient, options: RuntimeApiOptions = {}): RuntimeApi {
  const newId = options.randomUUID ?? (() => crypto.randomUUID());
  const commandTimeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;
  const verifyTimeoutMs = options.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS;

  const readSignal = (signal: AbortSignal | undefined): AbortSignal => {
    const timeout = AbortSignal.timeout(readTimeoutMs);
    return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  };

  async function read<D extends z.ZodType>(
    path: string,
    schema: D,
    signal: AbortSignal | undefined,
  ): Promise<ClientResult<z.infer<D>>> {
    return localize(await client.get(path, schema, { signal: readSignal(signal) }));
  }

  async function command<D extends z.ZodType>(
    operation: string,
    schema: D,
    payload: unknown,
    ids: CommandIds | undefined,
    timeoutMs: number = commandTimeoutMs,
  ): Promise<CommandOutcome<z.infer<D>>> {
    const used = ids ?? newCommandIds(newId);
    const result = localize(
      await client.send("POST", `/api/commands/${operation}`, schema, {
        body: { ...used, payload },
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );
    return { ...used, result };
  }

  async function loadCapabilities(runtimeId: string, signal: AbortSignal | undefined): Promise<CapabilityLoad> {
    const result = await read(`${RUNTIMES_PATH}/${encodeURIComponent(runtimeId)}/capabilities`, capabilityReportSchema, signal);
    return result.ok ? { status: "ready", report: result.data } : { status: "error", error: result.error };
  }

  return {
    async loadRuntimes(signal) {
      const list = await read(RUNTIMES_PATH, runtimeListSchema, signal);
      if (!list.ok) return list;
      const entries = await Promise.all(
        list.data.runtimes.map(async (runtime): Promise<RuntimeEntry> => ({
          runtime,
          capabilities: await loadCapabilities(runtime.runtimeId, signal),
        })),
      );
      return { ok: true, data: entries, evidence: list.evidence };
    },
    discover: (ids) => command(RUNTIME_DISCOVER, runtimeListSchema, {}, ids),
    register: (input, ids) => command(RUNTIME_REGISTER, runtimeDescriptorSchema, input, ids),
    probe: (runtimeId, ids) => command(RUNTIME_PROBE, runtimeProbeSchema, { runtimeId }, ids),
    verifyCapabilities: (runtimeId, ids) =>
      command(
        RUNTIME_VERIFY_CAPABILITIES,
        runtimeVerificationSchema,
        { runtimeId, acknowledgeCost: true },
        ids,
        verifyTimeoutMs,
      ),
  };
}

export const runtimeApi: RuntimeApi = createRuntimeApi(createApiClient());
