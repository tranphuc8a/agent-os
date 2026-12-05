import type { FastifyInstance } from "fastify";
import { ok, type ApiResult, type Health } from "../../shared/contracts/index.js";

export function registerHealthRoute(app: FastifyInstance): void {
  app.get("/api/health", (): ApiResult<Health> => ok({ status: "ok" }, []));
}
