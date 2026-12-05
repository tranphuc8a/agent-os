import path from "node:path";
import {
  RUNTIME_ERROR_CODES,
  type RuntimeKind,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";

/**
 * Trust boundary of runtime.register: the browser names a path, the backend runs it. The allow-list
 * is an IDENTITY check on the file: the registered path and the file it finally resolves to must be
 * named like one of the CLI names of the declared kind (a link may also lead into the CLI's standard
 * install tree), so a registration cannot point the backend at a shell or another general program
 * through a link or a trailing slash. It does NOT vouch for the file's content: a file the user
 * deliberately names `claude` is run as such. See ADR 0013 (accepted residual risk).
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

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const TRAILING_SEPARATORS = /[\\/]+$/;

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
  if (rawPath.includes("\0")) {
    return refuse(RUNTIME_ERROR_CODES.pathNotAllowed, "The executable path is invalid.", "Enter a plain file path.");
  }
  if (platform === "win32") {
    if (/^[\\/]{2}/.test(rawPath)) {
      return refuse(
        RUNTIME_ERROR_CODES.pathNotAllowed,
        "Network (UNC) and device paths are not allowed.",
        "Register an executable on a local drive, for example C:\\Tools\\claude.exe.",
      );
    }
    if (WINDOWS_DRIVE_PATH.test(rawPath) === false) {
      return refuse(
        RUNTIME_ERROR_CODES.pathNotAbsolute,
        "The executable path must be absolute.",
        "Enter the full path to the runtime executable.",
      );
    }
    if (TRAILING_SEPARATORS.test(rawPath)) {
      return refuse(
        RUNTIME_ERROR_CODES.pathNotAllowed,
        "The executable path must name a file, not end with a separator.",
        "Remove the trailing separator.",
      );
    }
  } else if (!p.isAbsolute(rawPath)) {
    return refuse(
      RUNTIME_ERROR_CODES.pathNotAbsolute,
      "The executable path must be absolute.",
      "Enter the full path to the runtime executable.",
    );
  }
  const joined = p.normalize(rawPath);
  const normalizedPath = joined.length > 1 ? joined.replace(TRAILING_SEPARATORS, "") || joined : joined;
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

/**
 * Standard install trees a link may lead into although the target is not itself named like the CLI.
 * Claude Code's native installer makes `~/.local/bin/claude` a link to `.../claude/versions/<semver>`
 * (an ELF named by its version; verified on a real install, spike §1.1); the npm packages keep a Node
 * entry script under `node_modules/<package>/`. Matched on the fully resolved POSIX path only.
 */
const STANDARD_INSTALL_TARGETS: Readonly<Record<RuntimeKind, readonly RegExp[]>> = {
  "claude-code": [
    /\/claude\/versions\/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/,
    /\/node_modules\/@anthropic-ai\/claude-code\/(?:[^/]+\/)*[^/]+\.(?:c|m)?js$/,
  ],
  "gemini-cli": [/\/node_modules\/@google\/gemini-cli\/(?:[^/]+\/)*[^/]+\.(?:c|m)?js$/],
  "antigravity-cli": [],
};

/**
 * Second half of the allow-list, applied to the file the path finally resolves to (links followed).
 * Without a link the resolved name must still pass the plain policy; with a link it must either
 * pass it too (a link to another file named like the CLI) or, on POSIX, lie in the CLI's standard
 * install tree. A link to a shell or to any other program is refused. Returns undefined when fine.
 */
export function checkResolvedExecutable(
  kind: RuntimeKind,
  realPath: string,
  viaSymlink: boolean,
  platform: NodeJS.Platform,
): RuntimeReason | undefined {
  if (checkPathPolicy(kind, realPath, platform).ok) return undefined;
  if (viaSymlink && platform !== "win32" && STANDARD_INSTALL_TARGETS[kind].some((pattern) => pattern.test(realPath))) {
    return undefined;
  }
  return {
    code: RUNTIME_ERROR_CODES.pathNotAllowed,
    message: viaSymlink
      ? `The path is a link to a file that is not ${RUNTIME_DISPLAY_NAMES[kind]}'s own executable.`
      : `The file is not ${RUNTIME_DISPLAY_NAMES[kind]}'s own executable.`,
    nextAction: "Register the runtime's real executable (the link's target, if that is the runtime's own file).",
  };
}
