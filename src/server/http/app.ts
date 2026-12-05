import { randomUUID } from "node:crypto";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { sendError } from "./errors.js";
import { registerGuards } from "./guards.js";
import { registerHealthRoute } from "./health.js";

export type AppOptions = { port: number; logger?: boolean };

const CLIENT_ERROR_CODES: Record<number, string> = {
  400: "BAD_REQUEST",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
};

function codeForStatus(status: number): string {
  return CLIENT_ERROR_CODES[status] ?? `HTTP_${status}`;
}

export function buildApp({ port, logger = false }: AppOptions): FastifyInstance {
  const app = Fastify({ logger, genReqId: () => randomUUID() });

  registerGuards(app, port);
  registerHealthRoute(app);

  app.setNotFoundHandler((request, reply) =>
    sendError(request, reply, 404, "NOT_FOUND", "Route not found"),
  );
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = typeof error.statusCode === "number" && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) request.log.error(error);
    else request.log.warn(error);
    return sendError(
      request,
      reply,
      status,
      status === 500 ? "INTERNAL_ERROR" : codeForStatus(status),
      status === 500 ? "Internal server error" : error.message,
      status === 500,
    );
  });

  return app;
}
