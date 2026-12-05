import { describe, expect, it } from "vitest";
import {
  checkPathPolicy,
  scanFileNames,
  shimFileNames,
} from "../../../src/server/domain/runtime/executablePolicy.js";

describe("checkPathPolicy (posix rules)", () => {
  it("accepts the allow-listed names for each kind", () => {
    expect(checkPathPolicy("claude-code", "/opt/bin/claude", "linux")).toMatchObject({ ok: true });
    expect(checkPathPolicy("gemini-cli", "/opt/bin/gemini", "linux")).toMatchObject({ ok: true });
    expect(checkPathPolicy("antigravity-cli", "/opt/bin/agy", "linux")).toMatchObject({ ok: true });
  });

  it("normalizes the path it stores", () => {
    const verdict = checkPathPolicy("claude-code", "/opt/x/../bin//claude", "linux");
    expect(verdict).toMatchObject({ ok: true, normalizedPath: "/opt/bin/claude", pathKey: "/opt/bin/claude" });
  });

  it("rejects arbitrary programs and other kinds' CLIs (names are case sensitive)", () => {
    for (const [kind, file] of [
      ["claude-code", "/bin/sh"],
      ["claude-code", "/usr/bin/node"],
      ["claude-code", "/opt/bin/Claude"],
      ["claude-code", "/opt/bin/claude.sh"],
      ["claude-code", "/opt/bin/gemini"],
      ["gemini-cli", "/opt/bin/agy"],
    ] as const) {
      expect(checkPathPolicy(kind, file, "linux")).toMatchObject({
        ok: false,
        code: "RUNTIME_PATH_NOT_ALLOWED",
      });
    }
  });

  it("rejects relative paths before anything else", () => {
    for (const rel of ["claude", "./claude", "bin/claude", "../claude"]) {
      expect(checkPathPolicy("claude-code", rel, "linux")).toMatchObject({
        ok: false,
        code: "RUNTIME_PATH_NOT_ABSOLUTE",
      });
    }
  });
});

describe("checkPathPolicy (win32 rules, on any host)", () => {
  it("accepts a native .exe, any case, and keys the path case-insensitively", () => {
    const verdict = checkPathPolicy("claude-code", "C:\\Tools\\CLAUDE.EXE", "win32");
    expect(verdict).toMatchObject({ ok: true, normalizedPath: "C:\\Tools\\CLAUDE.EXE", pathKey: "c:\\tools\\claude.exe" });
    expect(checkPathPolicy("antigravity-cli", "d:/x/agy.exe", "win32")).toMatchObject({ ok: true });
  });

  it("refuses .cmd/.bat shims with guidance, not as a generic name error", () => {
    for (const file of ["C:\\npm\\gemini.cmd", "C:\\npm\\GEMINI.BAT"]) {
      const verdict = checkPathPolicy("gemini-cli", file, "win32");
      expect(verdict).toMatchObject({ ok: false, code: "RUNTIME_SHIM_UNSUPPORTED" });
      if (!verdict.ok) expect(verdict.reason.nextAction).toMatch(/\.exe/);
    }
  });

  it("refuses other extensions, other names and posix-style roots", () => {
    expect(checkPathPolicy("claude-code", "C:\\x\\claude", "win32")).toMatchObject({ code: "RUNTIME_PATH_NOT_ALLOWED" });
    expect(checkPathPolicy("claude-code", "C:\\x\\claude.ps1", "win32")).toMatchObject({ code: "RUNTIME_PATH_NOT_ALLOWED" });
    expect(checkPathPolicy("claude-code", "C:\\Windows\\System32\\cmd.exe", "win32")).toMatchObject({
      code: "RUNTIME_PATH_NOT_ALLOWED",
    });
    expect(checkPathPolicy("claude-code", "claude.exe", "win32")).toMatchObject({ code: "RUNTIME_PATH_NOT_ABSOLUTE" });
  });
});

describe("scan names", () => {
  it("scans .exe names on win32 (shims listed separately) and bare names elsewhere", () => {
    expect(scanFileNames("claude-code", "win32")).toEqual(["claude.exe"]);
    expect(scanFileNames("antigravity-cli", "linux")).toEqual(["agy"]);
    expect(shimFileNames("gemini-cli", "win32")).toEqual(["gemini.cmd", "gemini.bat"]);
    expect(shimFileNames("gemini-cli", "linux")).toEqual([]);
  });
});
