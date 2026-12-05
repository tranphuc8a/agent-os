import fs from "node:fs";
import path from "node:path";

export type WorkingDirectoryProblem =
  | "not_absolute"
  | "missing"
  | "not_directory"
  | "symlink"
  | "path_changed"
  | "outside_root"
  | "replaced";

export type WorkingDirectoryVerdict =
  | { ok: true; canonicalPath: string }
  | { ok: false; problem: WorkingDirectoryProblem };

/** The filesystem calls the check makes; only tests replace them (to place a swap between two of the calls). */
export type WorkingDirectoryFs = Pick<
  typeof fs,
  "openSync" | "fstatSync" | "closeSync" | "realpathSync" | "statSync" | "lstatSync"
>;

export type VerifyWorkingDirectoryOptions = {
  fs?: WorkingDirectoryFs;
  /** Canonical granted root the directory must still be inside. Omitted: the directory only has to be canonical. */
  workspaceRoot?: string;
  platform?: NodeJS.Platform;
};

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function isSymlink(target: string, io: WorkingDirectoryFs): boolean {
  try {
    return io.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function pathApi(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

function samePath(platform: NodeJS.Platform, a: string, b: string): boolean {
  const api = pathApi(platform);
  const left = api.normalize(a).replace(/[\\/]+$/, "");
  const right = api.normalize(b).replace(/[\\/]+$/, "");
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function isInside(platform: NodeJS.Platform, root: string, target: string): boolean {
  const api = pathApi(platform);
  const fold = (value: string): string => (platform === "win32" ? value.toLowerCase() : value);
  const relative = api.relative(fold(api.normalize(root)), fold(api.normalize(target)));
  return relative === "" || (!relative.startsWith("..") && !api.isAbsolute(relative));
}

/**
 * Last check before a process is started in a directory the workspace guard approved earlier
 * (TOCTOU contract of SessionStartRequest.cwd). On POSIX the directory is opened with O_NOFOLLOW and
 * O_DIRECTORY (a final symlink is refused by the kernel), then the path is resolved again: it must still
 * be its own canonical path, inside the granted root, and name the very directory that was opened
 * (same device and inode). Windows has no such open flags, so it checks lstat + realpath instead.
 */
export function verifyWorkingDirectory(
  cwd: string,
  options: VerifyWorkingDirectoryOptions = {},
): WorkingDirectoryVerdict {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const io = options.fs ?? fs;
  if (typeof cwd !== "string" || cwd.includes("\0") || !api.isAbsolute(cwd)) {
    return { ok: false, problem: "not_absolute" };
  }

  let openedDev: number | bigint | undefined;
  let openedIno: number | bigint | undefined;
  if (platform === "win32") {
    try {
      const stat = io.lstatSync(cwd);
      if (stat.isSymbolicLink()) return { ok: false, problem: "symlink" };
      if (!stat.isDirectory()) return { ok: false, problem: "not_directory" };
    } catch (error) {
      return { ok: false, problem: errnoCode(error) === "ENOENT" ? "missing" : "path_changed" };
    }
  } else {
    let fd: number;
    try {
      fd = io.openSync(cwd, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ELOOP") return { ok: false, problem: "symlink" };
      if (code === "ENOTDIR") return { ok: false, problem: isSymlink(cwd, io) ? "symlink" : "not_directory" };
      if (code === "ENOENT") return { ok: false, problem: "missing" };
      return { ok: false, problem: "path_changed" };
    }
    try {
      const stat = io.fstatSync(fd);
      openedDev = stat.dev;
      openedIno = stat.ino;
    } finally {
      io.closeSync(fd);
    }
  }

  let real: string;
  try {
    real = io.realpathSync(cwd);
  } catch {
    return { ok: false, problem: "path_changed" };
  }
  if (!samePath(platform, real, cwd)) return { ok: false, problem: "path_changed" };
  if (options.workspaceRoot !== undefined && !isInside(platform, options.workspaceRoot, real)) {
    return { ok: false, problem: "outside_root" };
  }
  if (openedDev !== undefined && openedIno !== undefined) {
    try {
      const named = io.statSync(real);
      if (named.dev !== openedDev || named.ino !== openedIno) return { ok: false, problem: "replaced" };
    } catch {
      return { ok: false, problem: "replaced" };
    }
  }
  return { ok: true, canonicalPath: real };
}
