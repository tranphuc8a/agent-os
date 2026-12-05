import path from "node:path";
import { hasControlCharacters } from "../../../shared/contracts/projects.js";

/**
 * How a requested path is read before any filesystem access:
 * - `absolute` / `relative`: a plain local path form;
 * - `unsupported_form`: a form that cannot be canonicalized or compared safely (Windows UNC, device
 *   `\\?\` / `\\.\`, drive-less rooted or drive-relative paths, reserved device names, alternate
 *   data streams) - treated as outside the granted scope;
 * - `malformed`: not a usable path at all (NUL/control characters, aliasing trailing dot or space).
 */
export type PathForm = "absolute" | "relative" | "unsupported_form" | "malformed";

/** Pure path rules of one platform (no I/O). `win32` is testable on any OS through node:path.win32. */
export type PathPolicy = {
  readonly platform: "win32" | "posix";
  readonly path: path.PlatformPath;
  readonly sep: string;
  classify(input: string): PathForm;
  /** Root prefix of an absolute path (`/`, `C:\`). */
  rootOf(absolute: string): string;
  /** Non-empty components after the root prefix; "." and ".." are kept for the physical walk. */
  split(rest: string): string[];
  /** Comparison key: normalized, no trailing separator, case-folded on win32. */
  comparable(value: string): string;
  equal(a: string, b: string): boolean;
  /** True when `candidate` is `root` or below it (both canonical). Different drives are never inside. */
  isInside(root: string, candidate: string): boolean;
  /** Lexical absolute form for display when nothing could be resolved (never used for decisions). */
  displayPath(absolute: string): string;
};

const WIN32_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const WIN32_DRIVE_PREFIX = /^[A-Za-z]:/;
const WIN32_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

function stripTrailingSeparators(value: string, sep: string, rootLength: number): string {
  let end = value.length;
  while (end > rootLength && (value[end - 1] === sep || (sep === "\\" && value[end - 1] === "/"))) end -= 1;
  return value.slice(0, end);
}

function createPosixPolicy(): PathPolicy {
  const p = path.posix;
  const comparable = (value: string): string => {
    const normalized = p.normalize(value);
    return stripTrailingSeparators(normalized, "/", 1);
  };
  return {
    platform: "posix",
    path: p,
    sep: "/",
    classify: (input) => {
      if (hasControlCharacters(input)) return "malformed";
      return input.startsWith("/") ? "absolute" : "relative";
    },
    rootOf: () => "/",
    split: (rest) => rest.split("/").filter((part) => part !== ""),
    comparable,
    equal: (a, b) => comparable(a) === comparable(b),
    isInside: (root, candidate) => {
      const r = comparable(root);
      const c = comparable(candidate);
      if (r === c) return true;
      const prefix = r.endsWith("/") ? r : `${r}/`;
      return c.startsWith(prefix);
    },
    displayPath: (absolute) => p.normalize(absolute),
  };
}

function createWin32Policy(): PathPolicy {
  const p = path.win32;
  const comparable = (value: string): string => {
    const normalized = p.normalize(value).toLowerCase();
    return stripTrailingSeparators(normalized, "\\", p.parse(normalized).root.length);
  };
  const split = (rest: string): string[] => rest.split(/[\\/]/).filter((part) => part !== "");
  return {
    platform: "win32",
    path: p,
    sep: "\\",
    classify: (input) => {
      if (hasControlCharacters(input)) return "malformed";
      const absolute = WIN32_DRIVE_ABSOLUTE.test(input);
      if (!absolute) {
        // UNC, \\?\ and \\.\ prefixes, a single leading slash (drive-less) and `C:foo` (drive-relative).
        if (input.startsWith("\\") || input.startsWith("/") || WIN32_DRIVE_PREFIX.test(input)) {
          return "unsupported_form";
        }
      }
      const rest = absolute ? input.slice(3) : input;
      for (const part of split(rest)) {
        if (part === "." || part === "..") continue;
        if (part.includes(":") || part.includes("*") || part.includes("?") || part.includes('"')) {
          return "unsupported_form";
        }
        if (WIN32_RESERVED.test(part)) return "unsupported_form";
        if (part.endsWith(".") || part.endsWith(" ")) return "malformed";
      }
      return absolute ? "absolute" : "relative";
    },
    rootOf: (absolute) => p.parse(absolute).root,
    split,
    comparable,
    equal: (a, b) => comparable(a) === comparable(b),
    isInside: (root, candidate) => {
      const r = comparable(root);
      const c = comparable(candidate);
      if (r === c) return true;
      const prefix = r.endsWith("\\") ? r : `${r}\\`;
      return c.startsWith(prefix);
    },
    displayPath: (absolute) => p.normalize(absolute),
  };
}

export function createPathPolicy(platform: NodeJS.Platform = process.platform): PathPolicy {
  return platform === "win32" ? createWin32Policy() : createPosixPolicy();
}
