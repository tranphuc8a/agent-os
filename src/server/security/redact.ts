import type { FastifyRequest } from "fastify";

const CENSOR = "[redacted]";

/** Masks the bootstrap token wherever a URL (or any logged string) carries it. */
export function redactUrl(url: string): string {
  return url.replace(/([?&;]bootstrap=)[^&#\s]*/gi, `$1${CENSOR}`);
}

/** pino redact paths for headers that carry session/CSRF secrets, in case a headers object is ever logged. */
export const REDACT_PATHS = [
  "req.headers.cookie",
  'req.headers["x-csrf-token"]',
  "headers.cookie",
  'headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'headers["set-cookie"]',
];

/** Request serializer: no headers at all, URL query masked. */
export function serializeRequest(request: FastifyRequest): Record<string, unknown> {
  return {
    method: request.method,
    url: redactUrl(request.url),
    host: request.headers.host,
    remoteAddress: request.ip,
  };
}

export type LoggerOptions = {
  level: string;
  stream?: NodeJS.WritableStream;
  serializers: { req: typeof serializeRequest };
  redact: { paths: string[]; censor: string };
};

export function buildLoggerOptions(stream?: NodeJS.WritableStream): LoggerOptions {
  return {
    level: "info",
    ...(stream === undefined ? {} : { stream }),
    serializers: { req: serializeRequest },
    redact: { paths: REDACT_PATHS, censor: CENSOR },
  };
}
