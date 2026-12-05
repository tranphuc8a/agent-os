import { SESSION_ERROR_CODES, type RuntimeSessionHandle } from "../../../shared/contracts/index.js";
import type { RuntimeModuleDeps } from "../../application/runtime/ports.js";
import { SessionPortError, type SessionRuntimePort } from "../../application/sessions/runtimePort.js";
import type { Db } from "../sqlite/database.js";
import { findRuntime } from "../sqlite/runtimeRepository.js";
import { ClaudeSessionRuntime, type ClaudeSessionRuntimeOptions } from "./claudeSessionRuntime.js";

export type DefaultSessionPortDeps = {
  db: Db;
  runtime: Pick<RuntimeModuleDeps, "platform" | "files">;
  env?: NodeJS.ProcessEnv;
  claude?: Partial<Pick<ClaudeSessionRuntimeOptions, "maxConcurrent" | "initTimeoutMs" | "stop" | "shutdownStop" | "maxBudgetUsd">>;
};

const NO_DRIVER_MESSAGE =
  "Chưa có bộ điều khiển phiên cho loại runtime này (chỉ Claude Code được hỗ trợ; Gemini CLI và Antigravity CLI chưa được kiểm chứng).";

/**
 * Routes a session to the driver of the selected runtime's kind: `claude-code` -> ClaudeSessionRuntime;
 * `gemini-cli` and `antigravity-cli` have no driver yet (ADR 0009), so their starts are refused with
 * SESSION_RUNTIME_NOT_READY and nothing is spawned. The executable always comes from the stored runtime row.
 */
export function createDefaultSessionPort(deps: DefaultSessionPortDeps): SessionRuntimePort {
  const claude = new ClaudeSessionRuntime({
    ...deps.claude,
    platform: deps.runtime.platform,
    files: deps.runtime.files,
    ...(deps.env === undefined ? {} : { env: deps.env }),
    resolveRuntime: (runtimeId) => {
      const runtime = findRuntime(deps.db, runtimeId);
      if (runtime === undefined || runtime.kind !== "claude-code" || runtime.executablePath === null) return undefined;
      return { executablePath: runtime.executablePath, identity: runtime.executableIdentity };
    },
  });
  return {
    start: (request) => {
      const runtime = findRuntime(deps.db, request.session.runtimeId);
      if (runtime === undefined || runtime.kind !== "claude-code") {
        return Promise.reject(new SessionPortError(SESSION_ERROR_CODES.runtimeNotReady, NO_DRIVER_MESSAGE));
      }
      return claude.start(request);
    },
    send: (handle: RuntimeSessionHandle, text) => claude.send(handle, text),
    stop: (input) => claude.stop(input),
    shutdown: () => claude.shutdown(),
    killAllSync: () => {
      claude.killAllSync();
    },
  };
}
