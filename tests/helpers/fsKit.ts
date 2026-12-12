import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FsOps } from "../../src/server/infrastructure/filesystem/workspaceInspector.js";

export type TempDir = { root: string; cleanup(): void };

/** Fresh directory under the OS temp dir (path.join only, so it works on Windows too). */
export function makeTempDir(prefix = "agent-os-ws-"): TempDir {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** Directory link: a junction on Windows (no privilege needed), a symlink elsewhere. */
export function linkDirectory(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

function probeSymlinks(): boolean {
  const tmp = makeTempDir("agent-os-probe-");
  try {
    const target = path.join(tmp.root, "target");
    fs.mkdirSync(target);
    linkDirectory(target, path.join(tmp.root, "link"));
    return true;
  } catch {
    return false;
  } finally {
    tmp.cleanup();
  }
}

/** False where the OS refuses to create links (Windows without privilege and without junction support). */
export const symlinksSupported: boolean = probeSymlinks();

export const isWindows = process.platform === "win32";

/**
 * Whether serialized JSON text mentions `root` in any form it can take: as is, with its backslashes escaped the way
 * `JSON.stringify` writes them (the only form on Windows), or with forward slashes. A `not.toContain(root)` on JSON is
 * vacuous on Windows; assert `mentionsPath(text, root)` is false instead.
 */
export const mentionsPath = (text: string, root: string): boolean =>
  [root, JSON.stringify(root).slice(1, -1), root.replaceAll("\\", "/")].some((form) => form.length > 0 && text.includes(form));
export const isPosixRoot = !isWindows && typeof process.getuid === "function" && process.getuid() === 0;

type FakeNode = { type: "dir" } | { type: "file" } | { type: "link"; target: string };
type FakeEntry = readonly [string, "dir" | "file"] | readonly [string, "link", string];

export type FakeFs = FsOps & {
  /** Paths for which lstat/readlink/access/probe fail with EACCES. */
  deny(...paths: string[]): void;
};

function errno(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

/**
 * In-memory filesystem with Windows path semantics (case-insensitive keys, backslashes), so the
 * win32 inspector/guard logic is exercised on any host through node:path.win32.
 */
export function createFakeWin32Fs(entries: readonly FakeEntry[]): FakeFs {
  const p = path.win32;
  const key = (value: string): string => p.normalize(value).replace(/[\\/]+$/, "").toLowerCase();
  const nodes = new Map<string, FakeNode>();
  const denied = new Set<string>();
  const addDirs = (target: string): void => {
    const parent = p.dirname(target);
    if (parent === target) return;
    if (!nodes.has(key(parent))) {
      addDirs(parent);
      nodes.set(key(parent), { type: "dir" });
    }
  };
  for (const entry of entries) {
    addDirs(entry[0]);
    nodes.set(key(entry[0]), entry[1] === "link" ? { type: "link", target: entry[2] } : { type: entry[1] });
  }
  const need = (target: string): FakeNode => {
    if (denied.has(key(target))) throw errno("EACCES");
    const node = nodes.get(key(target)) ?? (p.parse(target).root === target ? { type: "dir" as const } : undefined);
    if (node === undefined) throw errno("ENOENT");
    return node;
  };
  return {
    lstat: (target) => {
      const node = need(target);
      return { isSymbolicLink: () => node.type === "link", isDirectory: () => node.type === "dir" };
    },
    readlink: (target) => {
      const node = need(target);
      if (node.type !== "link") throw errno("EINVAL");
      return node.target;
    },
    access: (target) => {
      need(target);
    },
    probeDirectory: (target) => {
      need(target);
    },
    deny: (...paths) => {
      for (const denial of paths) denied.add(key(denial));
    },
  };
}
