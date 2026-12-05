import fs from "node:fs";
import {
  RUNTIME_ERROR_CODES,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";

/** The filesystem calls the executable checks need; tests inject fakes or use real temp directories. */
export type ExecutableFs = {
  realpathSync(target: string): string;
  statSync(target: string): { isFile(): boolean };
  /** Throws when the file is not executable by this process. */
  accessExecutableSync(target: string): void;
};

export const nodeExecutableFs: ExecutableFs = {
  realpathSync: (target) => fs.realpathSync(target),
  statSync: (target) => fs.statSync(target),
  accessExecutableSync: (target) => {
    fs.accessSync(target, fs.constants.X_OK);
  },
};

export type ExecutableVerdict = { ok: true; realPath: string } | { ok: false; reason: RuntimeReason };

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function problem(code: string, message: string, nextAction: string): ExecutableVerdict {
  return { ok: false, reason: { code, message, nextAction } };
}

/**
 * Filesystem half of the executable checks: the path resolves (realpath), is a regular file and,
 * where the platform has an execute bit, is executable. Messages never echo the path.
 */
export function inspectExecutable(target: string, platform: NodeJS.Platform, files: ExecutableFs): ExecutableVerdict {
  let realPath: string;
  try {
    realPath = files.realpathSync(target);
  } catch (error) {
    const code = codeOf(error);
    if (code === "EACCES" || code === "EPERM") {
      return problem(
        RUNTIME_ERROR_CODES.accessDenied,
        "The executable path cannot be read.",
        "Check the permissions of the path.",
      );
    }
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
    return problem(
      RUNTIME_ERROR_CODES.accessDenied,
      "The executable path cannot be read.",
      "Check the permissions of the path.",
    );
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
  return { ok: true, realPath };
}
