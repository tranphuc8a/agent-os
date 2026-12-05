import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliProbeFacts } from "../../src/server/domain/runtime/lifecycle.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { isDeadOrZombie, waitFor } from "../helpers/processKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import { fakeRuntimeDeps, registerRuntime, run } from "./helpers/runtimeKit.js";

let dir: TempDir;
let h: Harness | undefined;
let auth: Auth;

beforeEach(() => {
  dir = makeTempDir("agent-os-shutdown-");
  h = undefined;
});

afterEach(async () => {
  await h?.close().catch(() => undefined);
  dir.cleanup();
});

describe.skipIf(isWindows)("stopping the processes the backend started", () => {
  it("a probe that is still running is killed by stopProcesses, so closing does not wait for it", async () => {
    h = await startHarness();
    auth = await h.login();
    const pidFile = path.join(dir.root, "probe.pid");
    const file = path.join(dir.root, "claude");
    fs.writeFileSync(file, `#!/bin/sh\necho $$ > '${pidFile}'\nsleep 30\necho 2.1.332\n`, { mode: 0o755 });
    const { runtimeId } = await registerRuntime(h, auth, "claude-code", file);

    const started = Date.now();
    const probing = run(h, auth, "runtime.probe", { runtimeId });
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() !== "", "the probe to start", 15_000);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));

    await h.container.stopProcesses();
    await waitFor(() => isDeadOrZombie(pid), "the probe process to be killed", 10_000);
    await probing;
    await h.app.close();
    expect(Date.now() - started).toBeLessThan(12_000);
  }, 60_000);

  it("killAllSync kills a running probe's process group without waiting (exit-handler safety net)", async () => {
    h = await startHarness();
    auth = await h.login();
    const pidFile = path.join(dir.root, "probe.pid");
    const file = path.join(dir.root, "claude");
    fs.writeFileSync(file, `#!/bin/sh\necho $$ > '${pidFile}'\nsleep 30\n`, { mode: 0o755 });
    const { runtimeId } = await registerRuntime(h, auth, "claude-code", file);
    const probing = run(h, auth, "runtime.probe", { runtimeId });
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() !== "", "the probe to start", 15_000);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    h.container.killAllSync();
    await waitFor(() => isDeadOrZombie(pid), "the process group to be killed", 10_000);
    await probing;
  }, 60_000);
});

describe.skipIf(isWindows)("verification never leaves a runtime stuck 'in progress'", () => {
  it("frees the runtime when the probe itself fails with an exception, so a later verification is accepted", async () => {
    const probe = vi.fn<() => Promise<CliProbeFacts>>();
    probe.mockRejectedValueOnce(new Error("probe exploded"));
    probe.mockResolvedValue({ execution: "ok", version: "2.1.332", authentication: "required", authenticationCheck: "ok" });
    const fake = fakeRuntimeDeps();
    fake.adapters["claude-code"].probe = probe;
    h = await startHarness({ runtime: { ...fake.deps, verifier: { verify: vi.fn() } } });
    auth = await h.login();
    const file = path.join(dir.root, "claude");
    fs.writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const { runtimeId } = await registerRuntime(h, auth, "claude-code", file);
    const first = await run(h, auth, "runtime.verifyCapabilities", { runtimeId, acknowledgeCost: true });
    expect(first.status).toBeGreaterThanOrEqual(400);
    const second = await run(h, auth, "runtime.verifyCapabilities", { runtimeId, acknowledgeCost: true });
    expect((second.body as { error?: { code?: string } }).error?.code).not.toBe("RUNTIME_VERIFICATION_IN_PROGRESS");
  });
});
