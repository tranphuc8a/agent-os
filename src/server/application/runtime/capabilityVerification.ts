import {
  CAPABILITY_NAMES,
  RUNTIME_ERROR_CODES,
  RUNTIME_VERIFY_CAPABILITIES,
  RUNTIME_VERIFY_EVIDENCE_SOURCE,
  verifyRuntimeCapabilitiesInputSchema,
  type CapabilityName,
  type RuntimeVerification,
} from "../../../shared/contracts/index.js";
import type { ProbeObservation } from "../../domain/runtime/lifecycle.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { recordCapabilityEvidence } from "./capabilityEvidence.js";
import { NOT_OBSERVED, type VerificationObservation } from "./capabilityVerifier.js";
import { validatePinnedExecutable } from "./pathCheck.js";
import type { RuntimeModuleDeps } from "./ports.js";
import { applyProbeObservation } from "./probeApplication.js";
import { reasonToMessage, runtimeFailure } from "./runtimeSupport.js";

const NOTE_MAX_CHARS = 500;

/** Longest the verification session may take before it is abandoned and its process tree stopped. */
export const VERIFICATION_HARD_LIMIT_MS = 100_000;

type VerifyPrepared =
  | { kind: "missing" }
  | { kind: "unsupported_kind" }
  | { kind: "no_verifier" }
  | { kind: "in_progress" }
  | {
      kind: "probe_only";
      executablePath: string | null;
      observedAt: string;
      observation: ProbeObservation;
      identity?: string;
    }
  | {
      kind: "observed";
      executablePath: string;
      identity: string;
      observedAt: string;
      observation: ProbeObservation;
      verification: VerificationObservation;
    };

type InFlight = { commandId: string; result: Promise<VerifyPrepared> };

const nowIso = (): string => new Date().toISOString();

function withHardLimit(
  verification: Promise<VerificationObservation>,
  onTimeout: () => void,
): Promise<VerificationObservation> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve(NOT_OBSERVED);
    }, VERIFICATION_HARD_LIMIT_MS);
    verification.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(NOT_OBSERVED);
      },
    );
  });
}

function costNote(costUsd: number | undefined): string {
  return costUsd === undefined ? "" : ` Chi phí ước tính của phiên kiểm chứng: ${costUsd.toFixed(4)} USD.`;
}

/**
 * `runtime.verifyCapabilities`: the only way start/output/stop become `supported` for a real runtime.
 * It costs real model usage, so the payload must acknowledge the cost; it runs ONE minimal session
 * (see CapabilityVerifier) only when a probe just found a valid login, records `supported` with
 * verified evidence for exactly what was observed, and never records `unsupported` or touches a
 * capability it did not observe. One verification per runtime at a time (a second command is refused,
 * except a retry of the same commandId, which joins the running one); a replayed commandId never runs it again.
 */
export function createVerifyCapabilitiesCommand(deps: RuntimeModuleDeps): Command {
  const inFlight = new Map<string, InFlight>();

  const run = async (runtimeId: string, db: Db): Promise<VerifyPrepared> => {
    const runtime = findRuntime(db, runtimeId);
    if (runtime === undefined) return { kind: "missing" };
    if (runtime.kind !== "claude-code") return { kind: "unsupported_kind" };
    const observedAt = nowIso();
    if (runtime.executablePath === null) {
      return {
        kind: "probe_only",
        executablePath: null,
        observedAt,
        observation: {
          pathProblem: {
            code: RUNTIME_ERROR_CODES.pathNotFound,
            message: "The runtime executable was not found on PATH.",
          },
        },
      };
    }
    const checked = validatePinnedExecutable(runtime.kind, runtime.executablePath, runtime.executableIdentity, deps);
    if (!checked.ok) {
      return {
        kind: "probe_only",
        executablePath: runtime.executablePath,
        observedAt,
        observation: { pathProblem: checked.reason },
      };
    }
    const cli = await deps.adapters[runtime.kind].probe(checked.realPath, { expectedIdentity: checked.identity });
    const probedAt = nowIso();
    if (cli.execution !== "ok" || cli.authentication !== "valid") {
      return {
        kind: "probe_only",
        executablePath: runtime.executablePath,
        observedAt: probedAt,
        observation: { cli },
        identity: checked.identity,
      };
    }
    const { verifier } = deps;
    if (verifier === undefined) return { kind: "no_verifier" };
    const verification = await withHardLimit(
      verifier.verify({ executablePath: checked.normalizedPath, expectedIdentity: checked.identity }),
      () => {
        void verifier.shutdown?.();
      },
    );
    return {
      kind: "observed",
      executablePath: runtime.executablePath,
      identity: checked.identity,
      observedAt: probedAt,
      observation: { cli },
      verification,
    };
  };

  return defineCommand({
    name: RUNTIME_VERIFY_CAPABILITIES,
    payloadSchema: verifyRuntimeCapabilitiesInputSchema,
    prepare: (payload, context): Promise<VerifyPrepared> => {
      const running = inFlight.get(payload.runtimeId);
      if (running !== undefined) {
        return running.commandId === context.commandId ? running.result : Promise.resolve({ kind: "in_progress" });
      }
      const result = run(payload.runtimeId, context.db).finally(() => {
        inFlight.delete(payload.runtimeId);
      });
      inFlight.set(payload.runtimeId, { commandId: context.commandId, result });
      return result;
    },
    handler: (tx, payload, ctx, prepared): CommandOutcome<RuntimeVerification> => {
      const runtime = findRuntime(tx.db, payload.runtimeId);
      if (prepared.kind === "missing" || runtime === undefined) {
        return runtimeFailure(RUNTIME_ERROR_CODES.notFound, "Runtime not found", payload.runtimeId);
      }
      switch (prepared.kind) {
        case "in_progress":
          return runtimeFailure(
            RUNTIME_ERROR_CODES.verificationInProgress,
            "Một phiên kiểm chứng của runtime này đang chạy; chờ nó kết thúc rồi thử lại.",
            runtime.runtimeId,
            true,
          );
        case "unsupported_kind":
          return runtimeFailure(
            RUNTIME_ERROR_CODES.capabilityUnknown,
            "Chưa có CLI để kiểm chứng cho loại runtime này; khả năng của nó giữ nguyên trạng thái chưa biết.",
            runtime.runtimeId,
          );
        case "no_verifier":
          return runtimeFailure(
            RUNTIME_ERROR_CODES.capabilityUnknown,
            "Bản này không có bộ kiểm chứng khả năng runtime.",
            runtime.runtimeId,
          );
        case "probe_only":
        case "observed":
          break;
      }
      if (
        prepared.executablePath !== runtime.executablePath ||
        (prepared.identity !== undefined && prepared.identity !== runtime.executableIdentity)
      ) {
        return runtimeFailure(
          RUNTIME_ERROR_CODES.eventConflict,
          "The runtime changed while it was being verified; run the verification again.",
          runtime.runtimeId,
          true,
        );
      }
      const applied = applyProbeObservation(tx, ctx, runtime, prepared.observation, prepared.observedAt);
      if (prepared.kind === "probe_only") {
        const { reason } = applied.resolved;
        return runtimeFailure(
          reason?.code ?? RUNTIME_ERROR_CODES.probeFailed,
          reason === undefined ? "Không kiểm chứng được runtime." : reasonToMessage(reason),
          runtime.runtimeId,
        );
      }

      const { verification } = prepared;
      const observed: CapabilityName[] = [];
      for (const capability of CAPABILITY_NAMES) {
        const seen = verification.capabilities[capability];
        if (!seen.observed) continue;
        const recorded = recordCapabilityEvidence(tx, ctx, {
          runtimeId: runtime.runtimeId,
          capability,
          state: "supported",
          observedAt: seen.observedAt,
          evidence: [{ source: RUNTIME_VERIFY_EVIDENCE_SOURCE, occurredAt: seen.observedAt, status: "verified" }],
          note: `${seen.note}${costNote(verification.costUsd)}`.slice(0, NOTE_MAX_CHARS),
        });
        if (recorded.ok !== false) observed.push(capability);
      }

      if (observed.length === 0) {
        return runtimeFailure(
          RUNTIME_ERROR_CODES.verificationFailed,
          `Phiên kiểm chứng không quan sát được khả năng nào; các khả năng giữ nguyên trạng thái cũ.${costNote(verification.costUsd)}`,
          runtime.runtimeId,
          true,
        );
      }
      const after = findRuntime(tx.db, runtime.runtimeId);
      const states = latestCapabilities(tx.db, runtime.runtimeId).states;
      return {
        data: {
          runtimeId: runtime.runtimeId,
          lifecycle: after?.lifecycle ?? applied.resolved.lifecycle,
          checkedAt: ctx.now(),
          capabilities: states,
          observed,
          ...(verification.costUsd === undefined ? {} : { costUsd: verification.costUsd }),
          ...(after?.reason === null || after?.reason === undefined ? {} : { reason: after.reason }),
        },
      };
    },
  });
}
