import fs from "node:fs";
import {
  RUNTIME_ERROR_CODES,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";

/** The filesystem calls the executable checks need; tests inject fakes or use real temp directories. */
export type ExecutableFs = {
  realpathSync(target: string): string;
  statSync(target: string): { isFile(): boolean };
  /** Like `statSync` but does not follow a final symbolic link. */
  lstatSync(target: string): { isSymbolicLink(): boolean };
  /** Throws when the file is not executable by this process. */
  accessExecutableSync(target: string): void;
  /** `dev:ino:size:mtimeNs:ctimeNs` of the file the path names (links followed). Throws when it cannot be read. */
  identitySync(target: string): string;
};

/**
 * Identity of a file at one moment: device, inode, size, modification time and change time. The change time
 * cannot be set by `touch`, so an in-place edit whose modification time was restored still shows. It tells a file
 * apart from a replacement made by accident or by a tool that does not hide its tracks; it says nothing about
 * what the file contains, and it does not stop a writer of the same user who can also move the clock.
 */
export function executableIdentityOf(target: string): string {
  const stat = fs.statSync(target, { bigint: true });
  return `${String(stat.dev)}:${String(stat.ino)}:${String(stat.size)}:${String(stat.mtimeNs)}:${String(stat.ctimeNs)}`;
}

export const nodeExecutableFs: ExecutableFs = {
  realpathSync: (target) => fs.realpathSync(target),
  statSync: (target) => fs.statSync(target),
  lstatSync: (target) => fs.lstatSync(target),
  accessExecutableSync: (target) => {
    fs.accessSync(target, fs.constants.X_OK);
  },
  identitySync: executableIdentityOf,
};

export type ExecutableVerdict =
  | {
      ok: true;
      /** Fully resolved file: this is what gets run. */
      realPath: string;
      /** The final component of the path was a symbolic link (directory links on the way do not count). */
      viaSymlink: boolean;
      identity: string;
    }
  | { ok: false; reason: RuntimeReason };

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function problem(code: string, message: string, nextAction: string): ExecutableVerdict {
  return { ok: false, reason: { code, message, nextAction } };
}

function unreadable(): ExecutableVerdict {
  return problem(
    RUNTIME_ERROR_CODES.accessDenied,
    "The executable path cannot be read.",
    "Check the permissions of the path.",
  );
}

/**
 * Filesystem half of the executable checks: the path resolves (realpath), is a regular file and,
 * where the platform has an execute bit, is executable; also reports whether the final component
 * was a link and the identity of the resolved file. Messages never echo the path.
 */
export function inspectExecutable(target: string, platform: NodeJS.Platform, files: ExecutableFs): ExecutableVerdict {
  let realPath: string;
  try {
    realPath = files.realpathSync(target);
  } catch (error) {
    const code = codeOf(error);
    if (code === "EACCES" || code === "EPERM") return unreadable();
    return problem(
      RUNTIME_ERROR_CODES.pathNotFound,
      "The executable path does not exist.",
      "Check the path, or register the correct one.",
    );
  }
  try {
    if (!files.statSync(realPath).isFile()) {
      return problem(
        RUNTIME_ERROR_CODES.pathNotFile,
        "The executable path is not a regular file.",
        "Pick the runtime's executable file, not a directory.",
      );
    }
  } catch {
    return unreadable();
  }
  if (platform !== "win32") {
    try {
      files.accessExecutableSync(realPath);
    } catch {
      return problem(
        RUNTIME_ERROR_CODES.accessDenied,
        "The file is not executable by this user.",
        "Make the file executable, or register another one.",
      );
    }
  }
  let viaSymlink: boolean;
  let identity: string;
  try {
    viaSymlink = files.lstatSync(target).isSymbolicLink();
    identity = files.identitySync(realPath);
  } catch {
    return unreadable();
  }
  return { ok: true, realPath, viaSymlink, identity };
}
