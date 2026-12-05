import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyWorkingDirectory } from "../../../src/server/infrastructure/filesystem/workingDirectory.js";
import { isWindows, linkDirectory, makeTempDir, symlinksSupported, type TempDir } from "../../helpers/fsKit.js";

let dir: TempDir;
let root: string;

beforeEach(() => {
  dir = makeTempDir("agent-os-wd-");
  root = fs.realpathSync(dir.root);
});

afterEach(() => {
  dir.cleanup();
});

describe("verifyWorkingDirectory", () => {
  it("accepts a canonical directory, with or without the granted root", () => {
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    expect(verifyWorkingDirectory(project)).toEqual({ ok: true, canonicalPath: project });
    expect(verifyWorkingDirectory(project, { workspaceRoot: root })).toEqual({ ok: true, canonicalPath: project });
    expect(verifyWorkingDirectory(root, { workspaceRoot: root }).ok).toBe(true);
  });

  it("refuses relative paths, missing paths and files", () => {
    expect(verifyWorkingDirectory("relative/dir")).toEqual({ ok: false, problem: "not_absolute" });
    expect(verifyWorkingDirectory(path.join(root, "nope"))).toEqual({ ok: false, problem: "missing" });
    const file = path.join(root, "file");
    fs.writeFileSync(file, "x");
    expect(verifyWorkingDirectory(file).ok).toBe(false);
  });

  it("refuses a directory outside the granted root, including a sibling that shares a name prefix", () => {
    const ws = path.join(root, "ws");
    const sibling = path.join(root, "ws-evil");
    fs.mkdirSync(ws);
    fs.mkdirSync(sibling);
    expect(verifyWorkingDirectory(sibling, { workspaceRoot: ws })).toEqual({ ok: false, problem: "outside_root" });
  });

  it.skipIf(isWindows || !symlinksSupported)("refuses a final symlink (O_NOFOLLOW) and a symlinked parent", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(path.join(outside, "inner"), { recursive: true });
    const link = path.join(root, "link");
    linkDirectory(outside, link);
    expect(verifyWorkingDirectory(link)).toEqual({ ok: false, problem: "symlink" });
    expect(verifyWorkingDirectory(path.join(link, "inner"))).toEqual({ ok: false, problem: "path_changed" });
  });

  it.skipIf(!symlinksSupported)("Windows semantics use lstat and realpath instead of open flags", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    const link = path.join(root, "link");
    linkDirectory(outside, link);
    const verdict = verifyWorkingDirectory(link, { platform: "win32" });
    expect(verdict.ok).toBe(false);
  });
});
