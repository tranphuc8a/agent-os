import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeExecutableFs } from "../../src/server/infrastructure/filesystem/executableInspector.js";
import { createDefaultRuntimeAdapters } from "../../src/server/infrastructure/runtime-adapters/index.js";
import { runFixedCommand } from "../../src/server/infrastructure/runtime-adapters/runFixedCommand.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import { listResult, probeResult, run } from "./helpers/runtimeKit.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";

// A shell-script stand-in for the claude CLI exercises the real PATH scan and the real runFixedCommand.
const FAKE_CLAUDE = `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY" ] || [ -n "$GITHUB_TOKEN" ]; then echo leaked; exit 9; fi
case "$1" in
  --version) echo "2.1.332 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":MODE,"authMethod":"oauth","email":"person@example.com"}'; exit EXIT;;
esac
exit 2
`;

let dir: TempDir;
let h: Harness;
let auth: Auth;
let published: StoredEvent[];

function writeClaude(loggedIn: boolean): void {
  const file = path.join(dir.root, "claude");
  fs.writeFileSync(file, FAKE_CLAUDE.replace("MODE", String(loggedIn)).replace("EXIT", loggedIn ? "0" : "1"));
  fs.chmodSync(file, 0o755);
}

beforeEach(async () => {
  published = [];
  dir = makeTempDir("agent-os-rtreal-");
  writeClaude(true);
  const platform = process.platform;
  const adapters = createDefaultRuntimeAdapters({
    platform,
    env: { PATH: dir.root, HOME: dir.root, ANTHROPIC_API_KEY: "sk-test-secret", GITHUB_TOKEN: "ghp_test" },
  });
  h = await startHarness({ runtime: { adapters, platform, files: nodeExecutableFs } });
  h.container.bus.subscribe((event) => {
    published.push(event);
  });
  auth = await h.login();
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

describe.skipIf(isWindows)("real adapters against a scripted claude executable", () => {
  it("discovers it on PATH, reads the version, and probes login without leaking secrets", async () => {
    const discovered = listResult.parse((await run(h, auth, "runtime.discover", {})).body);
    if (!discovered.ok) throw new Error("expected ok");
    const claude = discovered.data.runtimes.find((r) => r.kind === "claude-code");
    expect(claude).toMatchObject({
      lifecycle: "discovered",
      executablePath: path.join(dir.root, "claude"),
      installedVersion: "2.1.332",
    });
    expect(discovered.data.runtimes.find((r) => r.kind === "gemini-cli")?.lifecycle).toBe("not_installed");

    const probe = probeResult.parse((await run(h, auth, "runtime.probe", { runtimeId: claude?.runtimeId })).body);
    if (!probe.ok) throw new Error("expected ok");
    expect(probe.data).toMatchObject({ lifecycle: "unready", authenticationState: "valid", installedVersion: "2.1.332" });

    const everything = JSON.stringify([published, discovered, probe]);
    expect(everything).not.toContain("person@example.com");
    expect(everything).not.toContain("sk-test-secret");
    expect(everything).not.toContain("ghp_test");
  });

  it("exit 1 with loggedIn:false is authentication_required", async () => {
    writeClaude(false);
    const registered = await run(h, auth, "runtime.register", {
      kind: "claude-code",
      executablePath: path.join(dir.root, "claude"),
    });
    const id = registered.body.ok ? (registered.body.data as { runtimeId: string }).runtimeId : "";
    const probe = probeResult.parse((await run(h, auth, "runtime.probe", { runtimeId: id })).body);
    expect(probe.ok && probe.data).toMatchObject({
      lifecycle: "authentication_required",
      authenticationState: "required",
      reason: { code: "RUNTIME_AUTH_REQUIRED" },
    });
  });

  it("a script that hangs is killed at the timeout and reported as a failed probe, not as unsupported", async () => {
    const file = path.join(dir.root, "claude");
    fs.writeFileSync(file, "#!/bin/sh\nexec sleep 30\n");
    fs.chmodSync(file, 0o755);
    const quick = createDefaultRuntimeAdapters({
      platform: process.platform,
      env: { PATH: dir.root },
      run: (command) => runFixedCommand({ ...command, timeoutMs: 200 }),
    });
    const facts = await quick["claude-code"].probe(file);
    expect(facts.execution).toBe("failed");
  });
});
