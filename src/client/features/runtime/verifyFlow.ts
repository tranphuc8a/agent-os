import {
  CAPABILITY_NAMES,
  RUNTIME_ERROR_CODES,
  type RuntimeDescriptor,
  type RuntimeLifecycle,
  type RuntimeVerification,
} from "../../../shared/contracts/index.js";
import type { ApiClientError, ClientResult } from "../../api/client.js";
import type { CommandRunner } from "./commandRunner.js";
import type { RuntimeApi } from "./runtimeApi.js";
import { CAPABILITY_LABELS, describeLifecycle } from "./runtimeView.js";

export const VERIFY_BUTTON_LABEL = "Kiểm chứng khả năng";
export const VERIFY_MAX_COST_USD = 0.05;

export const VERIFY_COST_WARNING =
  "Sẽ chạy một phiên Claude Code thật tối thiểu, tốn khoảng vài phần trăm USD từ tài khoản của bạn, tối đa 0,05 USD; không ảnh hưởng dự án nào.";
export const VERIFY_ACK_LABEL = "Tôi hiểu phiên này có thể tốn chi phí từ tài khoản Claude của tôi (tối đa 0,05 USD).";
export const VERIFY_CONFIRM_LABEL = "Chạy kiểm chứng (có tốn phí)";
export const VERIFY_BUSY_TEXT = "Đang kiểm chứng… thường mất 20–90 giây, tối đa khoảng 100 giây. Đừng đóng trang.";
export const VERIFY_DIALOG_LINES: readonly string[] = [
  "Thời gian: thường 20–90 giây, tối đa khoảng 100 giây. Trong lúc chạy, các thao tác tìm runtime và đăng ký tạm bị khóa.",
  "Phiên chạy trong một thư mục tạm riêng, với model nhỏ và trần chi phí 0,05 USD; Agent OS không đọc hay sửa dự án nào.",
  "Chỉ khả năng thật sự quan sát được mới được ghi là «Đã xác minh hỗ trợ»; kết quả không bao giờ ghi «Không hỗ trợ».",
  "Claude Code có thể để lại một tệp phiên trong thư mục cấu hình của chính nó.",
];
export const NO_VERIFIER_TEXT =
  "Chưa có cách kiểm chứng khả năng cho loại runtime này (ADR 0009): khả năng giữ nguyên trạng thái «Chưa xác minh».";

export const verifyKey = (runtimeId: string): string => `verify:${runtimeId}`;
export const verifyButtonId = (runtimeId: string): string => `runtime-${runtimeId}-verify`;

export type VerifyAvailability =
  | { kind: "available" }
  | { kind: "blocked"; reason: string }
  | { kind: "no_verifier"; text: string };

const BLOCKED_LIFECYCLES: Readonly<Partial<Record<RuntimeLifecycle, string>>> = {
  not_installed: "Chưa cài runtime nên chưa thể kiểm chứng.",
  unregistered: "Runtime chưa được ghi nhận nên chưa thể kiểm chứng.",
  disabled: "Runtime đang tắt nên chưa thể kiểm chứng.",
  authentication_required:
    "Cần đăng nhập Claude Code bằng chính CLI trong terminal, rồi bấm «Kiểm tra» trước khi kiểm chứng.",
};

/** Only a Claude Code runtime that exists and is not waiting for a login can be verified (ADR 0009, 0013). */
export function verifyAvailability(runtime: RuntimeDescriptor): VerifyAvailability {
  if (runtime.kind !== "claude-code") return { kind: "no_verifier", text: NO_VERIFIER_TEXT };
  const blocked = BLOCKED_LIFECYCLES[runtime.lifecycle];
  if (blocked !== undefined) return { kind: "blocked", reason: blocked };
  if (runtime.executablePath === undefined) return { kind: "blocked", reason: BLOCKED_LIFECYCLES.not_installed ?? "" };
  return { kind: "available" };
}

/** The confirm button of the dialog is live only after an explicit acknowledgement and while idle. */
export const canConfirmVerify = (acknowledged: boolean, busy: boolean): boolean => acknowledged && !busy;

export function formatUsd(value: number): string {
  const digits = value < 0.01 ? 4 : 3;
  return `${value.toFixed(digits).replace(".", ",")} USD`;
}

export function describeVerifySuccess(name: string, result: RuntimeVerification): string {
  const observed = CAPABILITY_NAMES.filter((capability) => result.observed.includes(capability))
    .map((capability) => CAPABILITY_LABELS[capability])
    .join(", ");
  const cost = result.costUsd === undefined ? " Chi phí ước tính: runtime không báo." : ` Chi phí ước tính: ${formatUsd(result.costUsd)}.`;
  return `Đã kiểm chứng ${name}: ${observed} được xác minh là hỗ trợ; trạng thái runtime: ${describeLifecycle(result.lifecycle).label}.${cost}`;
}

/** Fixed text for the verification error codes the dialog flow knows; other errors keep their mapped text. */
export function describeVerifyFailure(error: ApiClientError): string | undefined {
  if (error.code === RUNTIME_ERROR_CODES.capabilityUnknown) return NO_VERIFIER_TEXT;
  return undefined;
}

export type VerifyDeps = {
  runner: CommandRunner;
  api: RuntimeApi;
  runtime: RuntimeDescriptor;
  /** True only after the user ticked the cost acknowledgement and confirmed in the dialog. */
  acknowledged: boolean;
};

/**
 * Starts the paid verification session. Without the explicit acknowledgement nothing is sent, and the
 * runner key blocks a second identical run while one is in flight (and keeps the command id after an
 * unknown outcome, so a retry is a replay, not a second paid session).
 */
export function startVerification({ runner, api, runtime, acknowledged }: VerifyDeps): Promise<ClientResult<RuntimeVerification> | undefined> {
  if (!acknowledged || verifyAvailability(runtime).kind !== "available") return Promise.resolve(undefined);
  const { name } = runtime;
  return runner.run({
    key: verifyKey(runtime.runtimeId),
    progress: `Đang kiểm chứng ${name} bằng một phiên thật… ${VERIFY_BUSY_TEXT}`,
    call: (ids) => api.verifyCapabilities(runtime.runtimeId, ids),
    success: (data) => describeVerifySuccess(name, data),
    failure: `Không thể kiểm chứng ${name}`,
    describeFailure: describeVerifyFailure,
  });
}
