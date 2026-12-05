import { describe, expect, it } from "vitest";
import {
  isForbiddenWorkspaceRoot,
  isInsideDataDir,
  type ProtectedLocations,
} from "../../../src/server/domain/projects/forbiddenLocations.js";
import { classifyRoot, type PathObservation } from "../../../src/server/domain/projects/observation.js";
import { createPathPolicy } from "../../../src/server/domain/projects/pathPolicy.js";

const posix = createPathPolicy("linux");
const win = createPathPolicy("win32");

const posixLocations: ProtectedLocations = { dataDirs: ["/home/ann/.local/share/agent-os"], homeDirs: ["/home/ann"] };
const winLocations: ProtectedLocations = {
  dataDirs: ["C:\\Users\\Ann\\AppData\\Roaming\\agent-os"],
  homeDirs: ["C:\\Users\\Ann"],
};

describe("isForbiddenWorkspaceRoot (posix)", () => {
  const forbidden = ["/etc", "/etc/ssh", "/usr", "/usr/bin", "/usr/lib/x", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/proc", "/sys", "/dev", "/root", "/home", "/home/ann"];
  const allowed = ["/home/ann/projects/demo", "/home/ann/.config", "/home/bob/demo", "/usr/local/src/demo", "/usr/src/demo", "/opt/demo", "/srv/site", "/tmp/x", "/mnt/Study/repos/a", "/etcetera", "/rootfs/a"];

  for (const dir of forbidden) {
    it(`forbids ${dir}`, () => {
      expect(isForbiddenWorkspaceRoot(posix, dir, posixLocations)).toBe(true);
    });
  }
  for (const dir of allowed) {
    it(`allows ${dir}`, () => {
      expect(isForbiddenWorkspaceRoot(posix, dir, posixLocations)).toBe(false);
    });
  }

  it("forbids the data directory, its ancestors and anything below it, but not a lookalike sibling", () => {
    const data = "/home/ann/.local/share/agent-os";
    for (const dir of [data, `${data}/sub`, "/home/ann/.local/share", "/home/ann/.local"]) {
      expect(isForbiddenWorkspaceRoot(posix, dir, posixLocations)).toBe(true);
    }
    expect(isForbiddenWorkspaceRoot(posix, `${data}-copy`, posixLocations)).toBe(false);
    expect(isForbiddenWorkspaceRoot(posix, "/home/ann/.local/share/other", posixLocations)).toBe(false);
  });

  it("without protected locations only the fixed system list applies", () => {
    expect(isForbiddenWorkspaceRoot(posix, "/home/ann")).toBe(false);
    expect(isForbiddenWorkspaceRoot(posix, "/etc")).toBe(true);
  });
});

describe("isForbiddenWorkspaceRoot (win32, pure path.win32)", () => {
  const forbidden = [
    "C:\\Windows",
    "c:\\WINDOWS\\System32",
    "D:\\Windows",
    "C:\\Program Files",
    "C:\\Program Files\\App",
    "C:\\Program Files (x86)",
    "C:\\ProgramData",
    "C:\\Users",
    "C:\\Users\\Ann",
    "C:\\users\\ann",
  ];
  const allowed = [
    "C:\\Users\\Ann\\Projects\\demo",
    "C:\\Users\\Bob\\demo",
    "C:\\Work\\Demo",
    "D:\\dev\\Windows-tools",
    "C:\\Program Filesystem",
    "C:\\Users2\\a",
  ];
  for (const dir of forbidden) {
    it(`forbids ${dir}`, () => {
      expect(isForbiddenWorkspaceRoot(win, dir, winLocations)).toBe(true);
    });
  }
  for (const dir of allowed) {
    it(`allows ${dir}`, () => {
      expect(isForbiddenWorkspaceRoot(win, dir, winLocations)).toBe(false);
    });
  }

  it("matches the data directory case-insensitively, with either separator form after normalisation", () => {
    expect(isForbiddenWorkspaceRoot(win, "c:\\users\\ann\\appdata\\roaming\\AGENT-OS\\x", winLocations)).toBe(true);
    expect(isForbiddenWorkspaceRoot(win, "C:\\Users\\Ann\\AppData", winLocations)).toBe(true);
    expect(isForbiddenWorkspaceRoot(win, "C:\\Users\\Ann\\AppData\\Local\\Other", winLocations)).toBe(false);
  });
});

describe("isInsideDataDir", () => {
  it("is true for the directory and anything below, false for ancestors and siblings", () => {
    const data = posixLocations.dataDirs[0] ?? "";
    expect(isInsideDataDir(posix, data, posixLocations)).toBe(true);
    expect(isInsideDataDir(posix, `${data}/a/b`, posixLocations)).toBe(true);
    expect(isInsideDataDir(posix, "/home/ann", posixLocations)).toBe(false);
    expect(isInsideDataDir(posix, `${data}-x`, posixLocations)).toBe(false);
    expect(isInsideDataDir(posix, "/home/ann")).toBe(false);
  });
});

describe("classifyRoot with a forbidden location", () => {
  const dir = (canonicalPath: string): PathObservation => ({
    kind: "resolved",
    canonicalPath,
    entry: "directory",
    readable: true,
    writable: true,
    links: [],
  });

  it("is invalid / forbidden_location with PROJECT_WORKSPACE_FORBIDDEN and exposes no canonical root", () => {
    const result = classifyRoot(dir("/etc"), posix, undefined, posixLocations);
    expect(result).toMatchObject({ accessibility: "invalid", reason: "forbidden_location", code: "PROJECT_WORKSPACE_FORBIDDEN" });
    expect(result.canonicalRoot).toBeUndefined();
  });

  it("takes precedence over a changed-root report for an already granted workspace", () => {
    expect(classifyRoot(dir("/etc"), posix, "/home/ann/demo", posixLocations)).toMatchObject({ reason: "forbidden_location" });
  });

  it("an ordinary directory is unaffected", () => {
    expect(classifyRoot(dir("/home/ann/demo"), posix, undefined, posixLocations)).toMatchObject({ accessibility: "available" });
  });
});
