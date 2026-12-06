import type { AddressInfo } from "node:net";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { CommandRegistry } from "../../../src/server/application/commands.js";
import { createDefaultCommandRegistry } from "../../../src/server/application/systemCommands.js";
import type { RuntimeModuleDeps } from "../../../src/server/application/runtime/ports.js";
import type { CollaborationModuleOptions } from "../../../src/server/application/collaboration/index.js";
import type { OrchestrationModuleOptions } from "../../../src/server/application/orchestration/index.js";
import type { ApprovalModuleOptions } from "../../../src/server/application/permissions/index.js";
import type { SessionModuleOptions } from "../../../src/server/application/sessions/module.js";
import { createContainer, type Container } from "../../../src/server/bootstrap/container.js";
import { buildApp, type AppOptions } from "../../../src/server/http/app.js";
import { apiResultSchema, sessionInfoSchema } from "../../../src/shared/contracts/index.js";
import { SseClient } from "./sse.js";

/** The port the app is told it serves on (Host allow-list); the real socket uses an ephemeral port. */
export const LOGICAL_PORT = 4321;
export const HOST_HEADER = `127.0.0.1:${LOGICAL_PORT}`;
export const TOKEN = "T0kenForStreamTests_0123456789abcdefghijklmnopq";

export type Auth = { cookie: string; csrf: string };

export type Harness = {
  app: FastifyInstance;
  container: Container;
  port: number;
  login(): Promise<Auth>;
  post(auth: Auth | null, operation: string, body: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  stream(options?: { auth?: Auth | null; path?: string; headers?: Record<string, string> }): Promise<SseClient>;
  close(): Promise<void>;
};

export type HarnessOptions = {
  dbPath?: string;
  dataDir?: string;
  commands?: CommandRegistry;
  /** MOD-01 collaborators (fake CLI adapters / filesystem); defaults to the real ones. */
  runtime?: RuntimeModuleDeps;
  /** MOD-05 runtime port (FakeSessionRuntime in tests) and supervisor tuning. */
  sessions?: SessionModuleOptions;
  /** MOD-09 clock / run-policy port. */
  approvals?: ApprovalModuleOptions;
  /** MOD-06 run lookup / transport / timeout; by default none of them exists. */
  collaboration?: CollaborationModuleOptions;
  /** MOD-07 scheduler. It is OFF in the harness unless a test turns it on (`scheduler: true`): most tests drive state by hand. */
  orchestration?: OrchestrationModuleOptions;
  app?: Partial<AppOptions>;
};

/** Real listening server on 127.0.0.1:0 (ephemeral) with a real SQLite DB and the real hooks. */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const container = createContainer(
    {
      host: "127.0.0.1",
      port: LOGICAL_PORT,
      dataDir: options.dataDir ?? "unused",
      dbPath: options.dbPath ?? ":memory:",
    },
    {
      ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
      ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
      ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
      ...(options.collaboration === undefined ? {} : { collaboration: options.collaboration }),
      orchestration: { ...options.orchestration, scheduler: options.orchestration?.scheduler ?? false },
    },
  );
  const app = buildApp({
    port: LOGICAL_PORT,
    bootstrapToken: TOKEN,
    container,
    commands: options.commands ?? createDefaultCommandRegistry({
        projects: container.projectDeps,
        runtime: container.runtimeDeps,
        sessions: container.sessions.commandDeps,
        approvals: container.approvals.service,
        collaboration: container.collaboration,
        orchestration: { observeGate: container.orchestration.observeGate },
      }),
    ...options.app,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  let closed = false;

  const login = async (): Promise<Auth> => {
    const res = await app.inject({
      method: "GET",
      url: `/?bootstrap=${TOKEN}`,
      headers: { host: HOST_HEADER, accept: "text/html" },
    });
    const id = /^agent_os_session=([^;]+)/.exec(String(res.headers["set-cookie"]))?.[1] ?? "";
    const cookie = `agent_os_session=${id}`;
    const info = await app.inject({ method: "GET", url: "/api/session", headers: { host: HOST_HEADER, cookie } });
    const parsed = apiResultSchema(sessionInfoSchema).parse(info.json());
    if (!parsed.ok) throw new Error("no session");
    return { cookie, csrf: parsed.data.csrfToken };
  };

  return {
    app,
    container,
    port,
    login,
    post: (auth, operation, body, headers = {}) => {
      const all: Record<string, string> = { host: HOST_HEADER, "content-type": "application/json", ...headers };
      if (auth !== null) {
        all["cookie"] = auth.cookie;
        all["x-csrf-token"] = auth.csrf;
      }
      return app.inject({
        method: "POST",
        url: `/api/commands/${operation}`,
        headers: all,
        payload: JSON.stringify(body),
      });
    },
    stream: ({ auth = null, path = "/api/events/stream", headers = {} } = {}) =>
      SseClient.connect({
        port,
        path,
        host: HOST_HEADER,
        headers: { ...(auth === null ? {} : { cookie: auth.cookie }), ...headers },
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      await app.close();
      await container.shutdown();
    },
  };
}
