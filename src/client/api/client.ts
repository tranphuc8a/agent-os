import { z } from "zod";
import {
  apiResultSchema,
  sessionInfoSchema,
  type ApiResult,
  type EvidenceRef,
} from "../../shared/contracts/index.js";

export const CSRF_HEADER = "x-csrf-token";

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";
export type Method = "GET" | WriteMethod;

export type ApiErrorKind =
  | "session_required"
  | "csrf"
  | "forbidden"
  | "not_found"
  | "server"
  | "network"
  | "invalid_response"
  | "api_error";

/** Error as shown to the user: `message` is a fixed Vietnamese string, never raw server text. */
export type ApiClientError = {
  kind: ApiErrorKind;
  /** Server error code when the reply was a valid ErrorEnvelope. */
  code?: string;
  message: string;
  retryable: boolean;
  correlationId?: string;
};

export const REPLAY_HEADER = "x-idempotent-replay";

export type ClientResult<T> =
  | {
      ok: true;
      data: T;
      evidence: EvidenceRef[];
      /** Present (true) only when the server answered from the stored result of an earlier execution. */
      replayed?: true;
    }
  | { ok: false; error: ApiClientError };

export const MESSAGES = {
  session_required: "Phiên làm việc hết hạn, hãy mở lại ứng dụng bằng start.sh/start.bat",
  csrf: "Yêu cầu bị từ chối vì thiếu xác thực CSRF. Hãy tải lại trang rồi thử lại.",
  forbidden: "Yêu cầu bị từ chối vì nguồn gửi không hợp lệ.",
  not_found: "Không tìm thấy tài nguyên được yêu cầu.",
  server: "Backend gặp lỗi nội bộ.",
  network: "Không kết nối được tới backend.",
  invalid_response: "Backend trả về dữ liệu không đúng định dạng mong đợi.",
  api_error: "Backend từ chối yêu cầu.",
} as const satisfies Record<ApiErrorKind, string>;

const CODE_KIND: Record<string, ApiErrorKind> = {
  SESSION_REQUIRED: "session_required",
  CSRF_REQUIRED: "csrf",
  HOST_NOT_ALLOWED: "forbidden",
  ORIGIN_NOT_ALLOWED: "forbidden",
  NOT_FOUND: "not_found",
  INTERNAL_ERROR: "server",
};

function errorOf(kind: ApiErrorKind, extra: Partial<ApiClientError> = {}): { ok: false; error: ApiClientError } {
  return { ok: false, error: { kind, message: MESSAGES[kind], retryable: false, ...extra } };
}

function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return "session_required";
  if (status === 404) return "not_found";
  if (status >= 500) return "server";
  return "api_error";
}

export type ApiClientOptions = {
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Prefix for request paths (default: same-origin root). */
  baseUrl?: string;
};

export type RequestOptions<B> = {
  body?: B;
  signal?: AbortSignal;
};

export type ApiClient = {
  get<D extends z.ZodType>(path: string, data: D, options?: RequestOptions<never>): Promise<ClientResult<z.infer<D>>>;
  send<D extends z.ZodType, B = unknown>(
    method: WriteMethod,
    path: string,
    data: D,
    options?: RequestOptions<B>,
  ): Promise<ClientResult<z.infer<D>>>;
  /** Forget the cached CSRF token (the next write reloads it from /api/session). */
  resetSession(): void;
};

/**
 * Same-origin typed API client (ADR 0004). The CSRF token is loaded lazily from GET /api/session
 * and attached to write methods only. Nothing is retried automatically: on 401/403-CSRF the cached
 * token is dropped so the caller's next attempt starts clean, but the failure is surfaced as is.
 */
export function createApiClient({ fetch: fetchImpl, baseUrl = "" }: ApiClientOptions = {}): ApiClient {
  const doFetch: typeof fetch = fetchImpl ?? ((input, init) => fetch(input, init));
  let csrfToken: string | null = null;

  async function call<D extends z.ZodType>(
    method: Method,
    path: string,
    data: D,
    headers: Record<string, string>,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<ClientResult<z.infer<D>>> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch {
      return errorOf("network", { retryable: true });
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return errorOf(response.ok ? "invalid_response" : kindForStatus(response.status));
    }
    const parsed = apiResultSchema(data).safeParse(json);
    if (!parsed.success) {
      return errorOf(response.ok ? "invalid_response" : kindForStatus(response.status));
    }
    // zod cannot narrow the union through the generic D, so state the (already validated) type.
    const result = parsed.data as ApiResult<z.infer<D>>;
    if (result.ok) {
      if (!response.ok) return errorOf("invalid_response");
      const replayed = response.headers.get(REPLAY_HEADER) === "true";
      return {
        ok: true,
        data: result.data,
        evidence: result.evidence,
        ...(replayed ? { replayed: true as const } : {}),
      };
    }
    const { code, retryable, correlationId } = result.error;
    const kind = CODE_KIND[code] ?? kindForStatus(response.status);
    if (kind === "session_required" || kind === "csrf") csrfToken = null;
    return errorOf(kind, { code, retryable, correlationId });
  }

  async function ensureCsrf(signal: AbortSignal | undefined): Promise<ClientResult<string>> {
    if (csrfToken !== null) return { ok: true, data: csrfToken, evidence: [] };
    const session = await call("GET", "/api/session", sessionInfoSchema, {}, undefined, signal);
    if (!session.ok) return session;
    csrfToken = session.data.csrfToken;
    return { ok: true, data: csrfToken, evidence: [] };
  }

  return {
    get: (path, data, options) => call("GET", path, data, {}, undefined, options?.signal),
    async send(method, path, data, options) {
      const csrf = await ensureCsrf(options?.signal);
      if (!csrf.ok) return csrf;
      return call(
        method,
        path,
        data,
        { "content-type": "application/json", [CSRF_HEADER]: csrf.data },
        options?.body ?? {},
        options?.signal,
      );
    },
    resetSession() {
      csrfToken = null;
    },
  };
}
