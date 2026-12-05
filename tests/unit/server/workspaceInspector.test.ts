import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPathPolicy } from "../../../src/server/domain/projects/pathPolicy.js";
import { MAX_LINK_HOPS, createWorkspaceInspector } from "../../../src/server/infrastructure/filesystem/workspaceInspector.js";
import { createFakeWin32Fs, isPosixRoot, isWindows, linkDirectory, makeTempDir, symlinksSupported, type TempDir } from "../../helpers/fsKit.js";

const policy = createPathPolicy();
const inspector = createWorkspaceInspector(policy);
let tmp: TempDir;
let ws: string;
let outside: string;

beforeEach(() => {
  tmp = makeTempDir();
  ws = path.join(tmp.root, "ws");
  outside = path.join(tmp.root, "outside");
  fs.mkdirSync(path.join(ws, "src"), { recursive: true });
  fs.writeFileSync(path.join(ws, "src", "a.txt"), "a");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "s");
});

afterEach(() => {
  fs.chmodSync(ws, 0o755);
  tmp.cleanup();
});

describe("real filesystem inspection", () => {
  it("resolves an existing directory and a file", () => {
    const dir = inspector.inspect(ws);
    expect(dir).toMatchObject({ kind: "resolved", entry: "directory", readable: true, links: [] });
    if (dir.kind === "resolved") expect(policy.equal(dir.canonicalPath, ws)).toBe(true);
    const file = inspector.inspect(path.join(ws, "src", "a.txt"));
    expect(file).toMatchObject({ kind: "resolved", entry: "other", readable: true });
  });

  it("reports a missing path with its deepest existing ancestor", () => {
    const result = inspector.inspect(path.join(ws, "src", "new", "deep.txt"));
    expect(result.kind).toBe("missing");
    if (result.kind === "missing") {
      expect(policy.equal(result.canonicalAncestor, path.join(ws, "src"))).toBe(true);
      expect(result.remainder).toEqual(["new", "deep.txt"]);
      expect(result.ancestorIsDirectory).toBe(true);
    }
  });

  it("treats a path below a regular file as missing under a non-directory", () => {
    const result = inspector.inspect(path.join(ws, "src", "a.txt", "child"));
    expect(result).toMatchObject({ kind: "missing", ancestorIsDirectory: false });
  });

  it("resolves .. physically", () => {
    const result = inspector.inspect(`${ws}${path.sep}src${path.sep}..${path.sep}src${path.sep}a.txt`);
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") expect(policy.equal(result.canonicalPath, path.join(ws, "src", "a.txt"))).toBe(true);
  });

  it.skipIf(!symlinksSupported)("follows a link that stays inside and records the crossing", () => {
    linkDirectory(path.join(ws, "src"), path.join(ws, "alias"));
    const result = inspector.inspect(path.join(ws, "alias", "a.txt"));
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") {
      expect(result.links).toHaveLength(1);
      expect(policy.equal(result.canonicalPath, path.join(ws, "src", "a.txt"))).toBe(true);
    }
  });

  it.skipIf(!symlinksSupported)("follows a link that leaves the root to its real outside location", () => {
    linkDirectory(outside, path.join(ws, "escape"));
    const result = inspector.inspect(path.join(ws, "escape", "secret.txt"));
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") {
      expect(policy.equal(result.canonicalPath, path.join(outside, "secret.txt"))).toBe(true);
      expect(policy.isInside(ws, result.canonicalPath)).toBe(false);
    }
  });

  it.skipIf(!symlinksSupported)("resolves .. after a link physically (escape via link/..)", () => {
    linkDirectory(path.join(outside), path.join(ws, "escape"));
    const result = inspector.inspect(`${ws}${path.sep}escape${path.sep}..${path.sep}ws`);
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") expect(policy.equal(result.canonicalPath, ws)).toBe(true);
    const up = inspector.inspect(`${ws}${path.sep}escape${path.sep}..`);
    if (up.kind === "resolved") expect(policy.equal(up.canonicalPath, tmp.root)).toBe(true);
  });

  it.skipIf(!symlinksSupported || isWindows)("a dangling link is unresolvable, never resolved", () => {
    fs.symlinkSync(path.join(tmp.root, "nowhere"), path.join(ws, "dangling"));
    expect(inspector.inspect(path.join(ws, "dangling"))).toMatchObject({ kind: "unresolvable", reason: "dangling_symlink" });
    expect(inspector.inspect(path.join(ws, "dangling", "x"))).toMatchObject({ kind: "unresolvable", reason: "dangling_symlink" });
  });

  it.skipIf(!symlinksSupported || isWindows)("a symlink loop is unresolvable", () => {
    fs.symlinkSync(path.join(ws, "b"), path.join(ws, "a"));
    fs.symlinkSync(path.join(ws, "a"), path.join(ws, "b"));
    expect(inspector.inspect(path.join(ws, "a"))).toMatchObject({ kind: "unresolvable", reason: "symlink_loop" });
  });

  it.skipIf(isWindows || isPosixRoot)("reports an unreadable directory as not readable (real permission evidence)", () => {
    fs.chmodSync(ws, 0o000);
    const result = inspector.inspect(ws);
    expect(result).toMatchObject({ kind: "resolved", entry: "directory", readable: false });
  });

  it.skipIf(isWindows || isPosixRoot)("reports a path below a non-traversable directory as denied", () => {
    fs.chmodSync(ws, 0o000);
    expect(inspector.inspect(path.join(ws, "src"))).toMatchObject({ kind: "denied" });
  });
});

describe("win32 resolution over an in-memory filesystem", () => {
  const win = createPathPolicy("win32");

  it("finds the same directory regardless of case and separator", () => {
    const fake = createFakeWin32Fs([["C:\\Work\\Demo", "dir"], ["C:\\Work\\Demo\\a.txt", "file"]]);
    const result = createWorkspaceInspector(win, fake).inspect("c:/work/DEMO/A.TXT");
    expect(result.kind).toBe("resolved");
  });

  it("follows a junction written in extended form and reports where it leads", () => {
    const fake = createFakeWin32Fs([
      ["C:\\ws\\link", "link", "\\\\?\\D:\\data\\"],
      ["D:\\data\\f.txt", "file"],
    ]);
    const result = createWorkspaceInspector(win, fake).inspect("C:\\ws\\link\\f.txt");
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") {
      expect(result.canonicalPath).toBe("D:\\data\\f.txt");
      expect(win.isInside("C:\\ws", result.canonicalPath)).toBe(false);
    }
  });

  it("follows a relative link target physically", () => {
    const fake = createFakeWin32Fs([
      ["C:\\ws\\a\\link", "link", "..\\b"],
      ["C:\\ws\\b\\f.txt", "file"],
    ]);
    const result = createWorkspaceInspector(win, fake).inspect("C:\\ws\\a\\link\\f.txt");
    expect(result).toMatchObject({ kind: "resolved", canonicalPath: "C:\\ws\\b\\f.txt" });
  });

  it("a UNC link target is unresolvable (cannot be judged)", () => {
    const fake = createFakeWin32Fs([["C:\\ws\\net", "link", "\\\\server\\share\\x"]]);
    expect(createWorkspaceInspector(win, fake).inspect("C:\\ws\\net")).toMatchObject({
      kind: "unresolvable",
      reason: "unsupported_link_target",
    });
  });

  it("a dangling link and a loop are unresolvable", () => {
    const fake = createFakeWin32Fs([
      ["C:\\ws\\gone", "link", "C:\\ws\\missing"],
      ["C:\\ws\\p", "link", "C:\\ws\\q"],
      ["C:\\ws\\q", "link", "C:\\ws\\p"],
    ]);
    const inspect = createWorkspaceInspector(win, fake);
    expect(inspect.inspect("C:\\ws\\gone")).toMatchObject({ kind: "unresolvable", reason: "dangling_symlink" });
    expect(inspect.inspect("C:\\ws\\p")).toMatchObject({ kind: "unresolvable", reason: "symlink_loop" });
    expect(MAX_LINK_HOPS).toBeGreaterThan(0);
  });

  it("maps EACCES during the walk to denied", () => {
    const fake = createFakeWin32Fs([["C:\\ws\\locked\\f.txt", "file"]]);
    fake.deny("C:\\ws\\locked");
    expect(createWorkspaceInspector(win, fake).inspect("C:\\ws\\locked\\f.txt")).toMatchObject({ kind: "denied" });
  });
});
