import {
  pingDataSchema,
  SYSTEM_PING,
  type PingData,
  type PingPayload,
} from "../../shared/contracts/index.js";
import { createApiClient, type ApiClient, type ClientResult } from "./client.js";

/** Per-attempt time limit; an expired attempt is an unknown outcome, handled like a network failure. */
export const COMMAND_TIMEOUT_MS = 10_000;

export type CommandIds = { commandId: string; correlationId: string };

export type PingOutcome = CommandIds & { result: ClientResult<PingData> };

export type SystemApiOptions = {
  /** Test seams. */
  randomUUID?: () => string;
  timeoutMs?: number;
};

export type SystemApi = {
  /**
   * Sends `system.ping` (diagnostic command). Pass `ids` to resend an earlier command on purpose
   * (same commandId => the server replays the stored result instead of executing again).
   */
  pingSystem(note?: string, ids?: CommandIds): Promise<PingOutcome>;
};

export function createSystemApi(client: ApiClient, options: SystemApiOptions = {}): SystemApi {
  const newId = options.randomUUID ?? (() => crypto.randomUUID());
  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;

  const attempt = (ids: CommandIds, payload: PingPayload): Promise<ClientResult<PingData>> =>
    client.send("POST", `/api/commands/${SYSTEM_PING}`, pingDataSchema, {
      body: { ...ids, payload },
      signal: AbortSignal.timeout(timeoutMs),
    });

  return {
    async pingSystem(note, ids) {
      const used: CommandIds = ids ?? { commandId: newId(), correlationId: newId() };
      const payload: PingPayload = note === undefined || note === "" ? {} : { note };
      let result = await attempt(used, payload);
      // A network failure or timeout leaves the outcome UNKNOWN: the command may or may not have
      // committed. Retrying ONCE with the SAME commandId is safe because the server is idempotent
      // (it returns the stored result if the first attempt did commit, executes it otherwise).
      // A fresh commandId here would risk a duplicate side effect, so it is never generated.
      // Definite answers (validation, auth, 5xx envelopes) are NOT retried automatically.
      if (!result.ok && result.error.kind === "network") {
        result = await attempt(used, payload);
      }
      return { ...used, result };
    },
  };
}

/** Application-wide instance on the same-origin default client (one cached CSRF token). */
export const systemApi: SystemApi = createSystemApi(createApiClient());
