import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RUNTIME_ERROR_CODES } from "../../../src/shared/contracts/index.js";
import { validateExecutable, validatePinnedExecutable } from "../../../src/server/application/runtime/pathCheck.js";
import { executableChanged } from "../../../src/server/application/runtime/executableChange.js";
import { executableIdentityOf, nodeExecutableFs } from "../../../src/server/infrastructure/filesystem/executableInspector.js";
import { isWindows, makeTempDir, type TempDir } from "../../helpers/fsKit.js";

let dir: TempDir | undefined;
afterEach(() => {
  dir?.cleanup();
  dir = undefined;
});

const deps = { platform: process.platform, files: nodeExecutableFs } as const;

describe.skipIf(isWindows)("the executable pin includes the change time", () => {
  function pinnedFile(): { file: string; identity: string } {
    dir = makeTempDir("agent-os-pin-");
    const file = path.join(dir.root, "claude");
    fs.writeFileSync(file, "#!/bin/sh\necho GOOD-CLAUDE-BINARY-00000\n", { mode: 0o755 });
    execFileSync("touch", ["-d", "@1700000000.123456789", file]);
    const checked = validateExecutable("claude-code", file, deps);
    if (!checked.ok) throw new Error("setup failed");
    return { file, identity: checked.identity };
  }

  it("has five fields: dev, inode, size, mtime and ctime", () => {
    const { identity } = pinnedFile();
    expect(identity.split(":")).toHaveLength(5);
  });

  it("an in-place overwrite of the same size with the modification time restored (touch -r) changes the pin", () => {
    const { file, identity } = pinnedFile();
    const reference = `${file}.ref`;
    fs.copyFileSync(file, reference);
    execFileSync("touch", ["-r", file, reference]);
    const original = fs.readFileSync(file, "utf8");
    const evil = "#!/bin/sh\necho EVIL\n".padEnd(original.length - 1, "#") + "\n";
    expect(evil).toHaveLength(original.length);
    const fd = fs.openSync(file, "r+");
    fs.writeSync(fd, evil, 0);
    fs.closeSync(fd);
    execFileSync("touch", ["-r", reference, file]);

    expect(fs.readFileSync(file, "utf8")).toContain("EVIL");
    const stat = fs.statSync(file, { bigint: true });
    expect(identity.split(":")[3]).toBe(String(stat.mtimeNs));
    expect(executableIdentityOf(file)).not.toBe(identity);
    const verdict = validatePinnedExecutable("claude-code", file, identity, deps);
    expect(verdict).toMatchObject({ ok: false, reason: { code: RUNTIME_ERROR_CODES.reprobeRequired } });
  });

  it("an untouched file keeps its pin across reads", () => {
    const { file, identity } = pinnedFile();
    fs.readFileSync(file);
    expect(validatePinnedExecutable("claude-code", file, identity, deps).ok).toBe(true);
  });

  it("a pin written before ctime was part of it (four fields) is refused until the runtime is probed again", () => {
    const { file, identity } = pinnedFile();
    const legacy = identity.split(":").slice(0, 4).join(":");
    const verdict = validatePinnedExecutable("claude-code", file, legacy, deps);
    expect(verdict).toMatchObject({ ok: false, reason: { code: RUNTIME_ERROR_CODES.reprobeRequired } });
  });
});

describe("executableChanged", () => {
  const current = "1:2:3:4:5";
  it("is not a change when there was no pin yet or the pin is the same", () => {
    expect(executableChanged(null, current)).toBe(false);
    expect(executableChanged(current, current)).toBe(false);
  });
  it("is a change when any field differs", () => {
    for (const other of ["9:2:3:4:5", "1:9:3:4:5", "1:2:9:4:5", "1:2:3:9:5", "1:2:3:4:9"]) {
      expect(executableChanged(other, current), other).toBe(true);
    }
  });
  it("a four-field pin of the same file is only an upgrade of the pin, not a change", () => {
    expect(executableChanged("1:2:3:4", current)).toBe(false);
    expect(executableChanged("1:2:3:9", current)).toBe(true);
  });
});
