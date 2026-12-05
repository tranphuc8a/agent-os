import path from "node:path";
import {
  RUNTIME_ERROR_CODES,
  type RuntimeKind,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";

/**
 * Trust boundary of runtime.register: the browser names a path, the backend runs it. Only files
 * whose name is one of the CLI names of the declared kind are ever accepted, so a registration can
 * never make the backend execute an arbitrary program. Passing the allow-list does not vouch for
 * the file's content; it only rules out arbitrary binaries such as a shell.
 */
export const ALLOWED_EXECUTABLE_NAMES: Readonly<Record<RuntimeKind, readonly string[]>> = {
  "claude-code": ["claude"],
  "gemini-cli": ["gemini"],
  "antigravity-cli": ["agy"],
};

export const RUNTIME_DISPLAY_NAMES: Readonly<Record<RuntimeKind, string>> = {
  "claude-code": "Claude Code",
  "gemini-cli": "Gemini CLI",
  "antigravity-cli": "Antigravity CLI",
};

const WINDOWS_SHIM_EXTENSIONS = [".cmd", ".bat"];

export type PathVerdict =
  | { ok: true; normalizedPath: string; pathKey: string }
  | { ok: false; code: string; reason: RuntimeReason };

function pathModule(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

export function pathKeyOf(normalizedPath: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath;
}

export const SHIM_NEXT_ACTION =
  "Windows cannot run .cmd/.bat shims without a shell. Register the native .exe, or the node.exe plus the CLI's own entry script, instead.";

function refuse(code: string, message: string, nextAction?: string): PathVerdict {
  return { ok: false, code, reason: { code, message, ...(nextAction === undefined ? {} : { nextAction }) } };
}

/**
 * Pure checks that come BEFORE any filesystem access (so the browser cannot probe which paths
 * exist): absolute for the host platform, executable name on the kind's allow-list, and on Windows
 * a real .exe (never a shell shim).
 */
export function checkPathPolicy(kind: RuntimeKind, rawPath: string, platform: NodeJS.Platform): PathVerdict {
  const p = pathModule(platform);
  if (!p.isAbsolute(rawPath)) {
    return refuse(
      RUNTIME_ERROR_CODES.pathNotAbsolute,
      "The executable path must be absolute.",
      "Enter the full path to the runtime executable.",
    );
  }
  const normalizedPath = p.normalize(rawPath);
  const base = p.basename(normalizedPath);
  const allowed = ALLOWED_EXECUTABLE_NAMES[kind];
  const names = allowed.join(", ");
  if (platform === "win32") {
    const extension = p.extname(base).toLowerCase();
    const stem = base.slice(0, base.length - extension.length).toLowerCase();
    if (!allowed.includes(stem)) {
      return refuse(
        RUNTIME_ERROR_CODES.pathNotAllowed,
        `The executable name is not allowed for ${RUNTIME_DISPLAY_NAMES[kind]} (expected: ${names}).`,
        "Pick the runtime's own executable.",
      );
    }
    if (WINDOWS_SHIM_EXTENSIONS.includes(extension)) {
      return refuse(
        RUNTIME_ERROR_CODES.shimUnsupported,
        "Command shims (.cmd/.bat) cannot be run without a shell.",
        SHIM_NEXT_ACTION,
      );
    }
    if (extension !== ".exe") {
      return refuse(
        RUNTIME_ERROR_CODES.pathNotAllowed,
        "On Windows only a native .exe can be registered.",
        SHIM_NEXT_ACTION,
      );
    }
  } else if (!allowed.includes(base)) {
    return refuse(
      RUNTIME_ERROR_CODES.pathNotAllowed,
      `The executable name is not allowed for ${RUNTIME_DISPLAY_NAMES[kind]} (expected: ${names}).`,
      "Pick the runtime's own executable.",
    );
  }
  return { ok: true, normalizedPath, pathKey: pathKeyOf(normalizedPath, platform) };
}

/** File names a PATH scan looks for (never shims: they cannot be spawned without a shell). */
export function scanFileNames(kind: RuntimeKind, platform: NodeJS.Platform): string[] {
  return ALLOWED_EXECUTABLE_NAMES[kind].map((name) => (platform === "win32" ? `${name}.exe` : name));
}

export function shimFileNames(kind: RuntimeKind, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return [];
  return ALLOWED_EXECUTABLE_NAMES[kind].flatMap((name) => WINDOWS_SHIM_EXTENSIONS.map((ext) => `${name}${ext}`));
}
