import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityVerifier } from "../../src/server/application/runtime/capabilityVerifier.js";
import { executableIdentityOf } from "../../src/server/infrastructure/filesystem/executableInspector.js";
import { createClaudeCodeAdapter } from "../../src/server/infrastructure/runtime-adapters/claudeCode.js";
import {
  isWindows,
  linkDirectory,
  makeTempDir,
  symlinksSupported,
  type TempDir,
} from "../helpers/fsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import {
  CLAUDE_OK,
  fakeRuntimeDeps,
  probeRuntime,
  registerRuntime,
  run,
} from "./helpers/runtimeKit.js";

let h: Harness;
let auth: Auth;
let dir: TempDir;
let fake: ReturnType<typeof fakeRuntimeDeps>;
let verifyMock: ReturnType<typeof vi.fn>;

async function boot(): Promise<void> {
  verifyMock = vi.fn(() =>
    Promise.resolve({
      capabilities: {
        start: {
          observed: true as const,
          observedAt: new Date().toISOString(),
          note: "ok",
        },
        output: { observed: false as const },
        stop: { observed: false as const },
      },
    }),
  );
  const verifier: CapabilityVerifier = {
    verify: verifyMock as CapabilityVerifier["verify"],
  };
  fake = fakeRuntimeDeps({ "claude-code": { probe: CLAUDE_OK } });
  h = await startHarness({ runtime: { ...fake.deps, verifier } });
  auth = await h.login();
}

function script(file: string, body = "exit 0"): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

const rows = () =>
  h.container.db
    .prepare(
      "SELECT runtime_id, executable_path, executable_identity FROM runtimes WHERE path_key IS NOT NULL",
    )
    .all() as {
    runtime_id: string;
    executable_path: string;
    executable_identity: string | null;
  }[];

const errorCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } }).error?.code;

beforeEach(async () => {
  dir = makeTempDir("agent-os-exe-boundary-");
  await boot();
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

describe.skipIf(!symlinksSupported || isWindows)(
  "runtime.register: what a path may lead to",
  () => {
    it("refuses a link named claude that leads to a shell, and registers nothing", async () => {
      const link = path.join(dir.root, "claude");
      fs.symlinkSync("/bin/sh", link);
      const res = await run(h, auth, "runtime.register", {
        kind: "claude-code",
        executablePath: link,
      });
      expect(res.status).toBe(422);
      expect(errorCode(res.body)).toBe("RUNTIME_PATH_NOT_ALLOWED");
      expect(rows()).toHaveLength(0);
    });

    it("refuses a chain of links that ends at another program, and a link to a directory", async () => {
      const hop = path.join(dir.root, "hop");
      fs.symlinkSync("/bin/sh", hop);
      const link = path.join(dir.root, "claude");
      fs.symlinkSync(hop, link);
      expect(
        errorCode(
          (
            await run(h, auth, "runtime.register", {
              kind: "claude-code",
              executablePath: link,
            })
          ).body,
        ),
      ).toBe("RUNTIME_PATH_NOT_ALLOWED");
      const dirLink = path.join(dir.root, "d", "claude");
      fs.mkdirSync(path.dirname(dirLink));
      fs.symlinkSync(dir.root, dirLink);
      expect(
        errorCode(
          (
            await run(h, auth, "runtime.register", {
              kind: "claude-code",
              executablePath: dirLink,
            })
          ).body,
        ),
      ).toBe("RUNTIME_PATH_NOT_FILE");
      expect(rows()).toHaveLength(0);
    });

    it("accepts the native installer layout (a link to .../claude/versions/<version>) and runs the resolved file", async () => {
      const target = script(
        path.join(dir.root, "share", "claude", "versions", "2.1.332"),
      );
      const link = path.join(dir.root, "bin", "claude");
      fs.mkdirSync(path.dirname(link));
      fs.symlinkSync(target, link);
      const registered = await registerRuntime(h, auth, "claude-code", link);
      expect(registered.executablePath).toBe(link);
      await probeRuntime(h, auth, registered.runtimeId);
      expect(fake.adapters["claude-code"].calls.probe).toEqual([
        fs.realpathSync(target),
      ]);
      expect(fake.adapters["claude-code"].calls.probeIdentity).toEqual([
        executableIdentityOf(target),
      ]);
    });

    it("accepts a link to another file named claude", async () => {
      const target = script(path.join(dir.root, "opt", "claude"));
      const link = path.join(dir.root, "bin", "claude");
      fs.mkdirSync(path.dirname(link));
      fs.symlinkSync(target, link);
      await expect(
        registerRuntime(h, auth, "claude-code", link),
      ).resolves.toMatchObject({ executablePath: link });
    });

    it("gives one file one runtime however the path is spelled (trailing slash, dot segments, a directory link)", async () => {
      const file = script(path.join(dir.root, "bin", "claude"));
      const viaLink = path.join(dir.root, "alias");
      linkDirectory(path.dirname(file), viaLink);
      const first = await registerRuntime(h, auth, "claude-code", file);
      const spellings = [
        `${file}/`,
        `${path.dirname(file)}/../bin/claude`,
        `${path.dirname(file)}//claude`,
        path.join(viaLink, "claude"),
      ];
      for (const spelling of spellings) {
        const res = await run(h, auth, "runtime.register", {
          kind: "claude-code",
          executablePath: spelling,
        });
        expect(
          (res.body as { data: { runtimeId: string } }).data.runtimeId,
          spelling,
        ).toBe(first.runtimeId);
      }
      expect(rows()).toHaveLength(1);
    });
  },
);

describe.skipIf(isWindows)("runtime.register: identity, not content", () => {
  it("accepts a regular file the user named claude (residual risk, documented in ADR 0013): only the identity is checked", async () => {
    const file = script(path.join(dir.root, "any", "claude"), "echo anything");
    await expect(
      registerRuntime(h, auth, "claude-code", file),
    ).resolves.toMatchObject({ lifecycle: "registered" });
    expect(rows()[0]?.executable_identity).toBe(executableIdentityOf(file));
  });
});

describe.skipIf(isWindows)("the pinned identity of a registered runtime", () => {
  async function registeredAndProbed() {
    const file = script(
      path.join(dir.root, "bin", "claude"),
      "exit 0 # original",
    );
    const registered = await registerRuntime(h, auth, "claude-code", file);
    await probeRuntime(h, auth, registered.runtimeId);
    return { file, runtimeId: registered.runtimeId };
  }

  const verify = (runtimeId: string) =>
    run(h, auth, "runtime.verifyCapabilities", {
      runtimeId,
      acknowledgeCost: true,
    });

  it("lets verification run while the file is the one that was probed", async () => {
    const { runtimeId } = await registeredAndProbed();
    const res = await verify(runtimeId);
    expect(res.status).toBe(200);
    expect(verifyMock).toHaveBeenCalledTimes(1);
    const input = verifyMock.mock.calls[0]?.[0] as {
      executablePath: string;
      expectedIdentity: string;
    };
    expect(input.expectedIdentity).toBe(rows()[0]?.executable_identity);
  });

  it("refuses verification of a file that changed since, asks for a new probe and runs nothing", async () => {
    const { file, runtimeId } = await registeredAndProbed();
    const probesBefore = fake.adapters["claude-code"].calls.probe.length;
    fs.writeFileSync(
      file,
      "#!/bin/sh\nexit 0 # replaced, and a different size\n",
      { mode: 0o755 },
    );
    const res = await verify(runtimeId);
    expect(res.status).not.toBe(200);
    expect(errorCode(res.body)).toBe("RUNTIME_REPROBE_REQUIRED");
    expect(verifyMock).not.toHaveBeenCalled();
    expect(fake.adapters["claude-code"].calls.probe).toHaveLength(probesBefore);
  });

  it.skipIf(isWindows)(
    "refuses a replacement with the same size and modification time but another inode",
    async () => {
      const { file, runtimeId } = await registeredAndProbed();
      const before = fs.statSync(file, { bigint: true });
      const replacement = `${file}.new`;
      fs.copyFileSync(file, replacement);
      fs.chmodSync(replacement, 0o755);
      execFileSync("touch", ["-r", file, replacement]);
      fs.renameSync(replacement, file);
      const after = fs.statSync(file, { bigint: true });
      expect(after.size).toBe(before.size);
      expect(after.mtimeNs).toBe(before.mtimeNs);
      expect(after.ino).not.toBe(before.ino);
      const res = await verify(runtimeId);
      expect(errorCode(res.body)).toBe("RUNTIME_REPROBE_REQUIRED");
      expect(verifyMock).not.toHaveBeenCalled();
    },
  );

  it("a new probe pins the file as it is now, and verification works again", async () => {
    const { file, runtimeId } = await registeredAndProbed();
    fs.writeFileSync(
      file,
      "#!/bin/sh\nexit 0 # replaced, and a different size\n",
      { mode: 0o755 },
    );
    expect(errorCode((await verify(runtimeId)).body)).toBe(
      "RUNTIME_REPROBE_REQUIRED",
    );
    await probeRuntime(h, auth, runtimeId);
    expect(rows()[0]?.executable_identity).toBe(executableIdentityOf(file));
    expect((await verify(runtimeId)).status).toBe(200);
    expect(verifyMock).toHaveBeenCalledTimes(1);
  });

  it("a runtime row written before the pin existed (NULL) is never verified until it is probed", async () => {
    const { runtimeId } = await registeredAndProbed();
    h.container.db
      .prepare(
        "UPDATE runtimes SET executable_identity = NULL WHERE runtime_id = ?",
      )
      .run(runtimeId);
    expect(errorCode((await verify(runtimeId)).body)).toBe(
      "RUNTIME_REPROBE_REQUIRED",
    );
    expect(verifyMock).not.toHaveBeenCalled();
    await probeRuntime(h, auth, runtimeId);
    expect((await verify(runtimeId)).status).toBe(200);
  });

  it("registering a changed file again starts over (must be probed); the same file keeps what was learned", async () => {
    const { file, runtimeId } = await registeredAndProbed();
    const same = await registerRuntime(h, auth, "claude-code", file);
    expect(same.lifecycle).not.toBe("registered");
    fs.writeFileSync(
      file,
      "#!/bin/sh\nexit 0 # replaced again, another size\n",
      { mode: 0o755 },
    );
    const changed = await registerRuntime(h, auth, "claude-code", file);
    expect(changed.runtimeId).toBe(runtimeId);
    expect(changed.lifecycle).toBe("registered");
    expect(rows()[0]?.executable_identity).toBe(executableIdentityOf(file));
  });
});

describe.skipIf(isWindows)("a swap between the check and the spawn of a probe", () => {
  it("does not run the new file: the real adapter compares the identity immediately before the spawn", async () => {
    const marker = path.join(dir.root, "RAN");
    const file = script(path.join(dir.root, "bin", "claude"), "echo 2.1.332");
    const pinned = executableIdentityOf(file);
    fs.writeFileSync(
      file,
      `#!/bin/sh\ntouch '${marker}'\necho 2.1.332 # swapped\n`,
      { mode: 0o755 },
    );
    const facts = await createClaudeCodeAdapter().probe(file, {
      expectedIdentity: pinned,
    });
    expect(facts.execution).toBe("failed");
    expect(fs.existsSync(marker)).toBe(false);
    const readOnly = await createClaudeCodeAdapter().readVersion(file, {
      expectedIdentity: pinned,
    });
    expect(readOnly.execution).toBe("failed");
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("runs the file when the identity still matches", async () => {
    const file = script(path.join(dir.root, "bin", "claude"), "echo 2.1.332");
    const facts = await createClaudeCodeAdapter().probe(file, {
      expectedIdentity: executableIdentityOf(file),
    });
    expect(facts.execution).toBe("ok");
    expect(facts.version).toBe("2.1.332");
  });
});
