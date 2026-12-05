import { describe, expect, it } from "vitest";
import {
  checkPathPolicy,
  checkResolvedExecutable,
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

describe("checkPathPolicy: one file, one key", () => {
  it("drops trailing separators, double separators and dot segments, so every spelling has the same key", () => {
    for (const spelling of ["/opt/bin/claude/", "/opt/bin/claude//", "/opt//bin/./claude", "/opt/x/../bin/claude", "/opt/bin/../bin/claude/"]) {
      expect(checkPathPolicy("claude-code", spelling, "linux")).toMatchObject({
        ok: true,
        normalizedPath: "/opt/bin/claude",
        pathKey: "/opt/bin/claude",
      });
    }
  });

  it("refuses a path with a NUL byte", () => {
    expect(checkPathPolicy("claude-code", "/opt/bin/claude\0x", "linux")).toMatchObject({ ok: false });
    expect(checkPathPolicy("claude-code", "C:\\x\\claude.exe\0", "win32")).toMatchObject({ ok: false });
  });
});

describe("checkPathPolicy: Windows UNC and device paths", () => {
  const refused = (rawPath: string) => checkPathPolicy("claude-code", rawPath, "win32");

  it("refuses every path that starts with two separators, whichever way they are written", () => {
    for (const unc of [
      "\\\\evil.example\\share\\claude.exe",
      "//evil.example/share/claude.exe",
      "\\/evil/share/claude.exe",
      "\\\\?\\UNC\\evil\\s\\claude.exe",
      "\\\\?\\C:\\x\\claude.exe",
      "\\\\.\\pipe\\claude.exe",
      "//./pipe/claude.exe",
    ]) {
      expect(refused(unc), unc).toMatchObject({ ok: false, code: "RUNTIME_PATH_NOT_ALLOWED" });
    }
  });

  it("refuses a trailing separator and anything that is not a drive-letter path", () => {
    expect(refused("C:\\x\\claude.exe\\")).toMatchObject({ ok: false, code: "RUNTIME_PATH_NOT_ALLOWED" });
    expect(refused("C:/x/claude.exe/")).toMatchObject({ ok: false, code: "RUNTIME_PATH_NOT_ALLOWED" });
    expect(refused("\\x\\claude.exe")).toMatchObject({ ok: false, code: "RUNTIME_PATH_NOT_ABSOLUTE" });
    expect(refused("C:claude.exe")).toMatchObject({ ok: false, code: "RUNTIME_PATH_NOT_ABSOLUTE" });
  });

  it("still accepts drive-letter paths with either separator", () => {
    expect(refused("C:\\Tools\\claude.exe")).toMatchObject({ ok: true });
    expect(refused("d:/Tools/claude.exe")).toMatchObject({ ok: true, normalizedPath: "d:\\Tools\\claude.exe" });
  });
});

describe("checkResolvedExecutable (the allow-list applied to the file a path resolves to)", () => {
  it("accepts a resolved file named like the CLI, with or without a link on the way", () => {
    expect(checkResolvedExecutable("claude-code", "/opt/claude-2/claude", false, "linux")).toBeUndefined();
    expect(checkResolvedExecutable("claude-code", "/opt/claude-2/claude", true, "linux")).toBeUndefined();
  });

  it("refuses a link to a shell or to any other program", () => {
    for (const target of ["/usr/bin/dash", "/bin/sh", "/usr/bin/node", "/opt/bin/claude.sh"]) {
      expect(checkResolvedExecutable("claude-code", target, true, "linux"), target).toMatchObject({
        code: "RUNTIME_PATH_NOT_ALLOWED",
      });
    }
    expect(checkResolvedExecutable("claude-code", "/usr/bin/dash", false, "linux")).toMatchObject({ code: "RUNTIME_PATH_NOT_ALLOWED" });
  });

  it("accepts a link into the CLI's standard install tree, and only a link", () => {
    for (const target of [
      "/home/u/.local/share/claude/versions/2.1.332",
      "/home/u/.local/share/claude/versions/2.2.0-beta.1",
      "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js",
      "/usr/lib/node_modules/@anthropic-ai/claude-code/bin/run.mjs",
    ]) {
      expect(checkResolvedExecutable("claude-code", target, true, "linux"), target).toBeUndefined();
      expect(checkResolvedExecutable("claude-code", target, false, "linux"), `${target} without a link`).toMatchObject({
        code: "RUNTIME_PATH_NOT_ALLOWED",
      });
    }
    expect(checkResolvedExecutable("gemini-cli", "/usr/lib/node_modules/@google/gemini-cli/dist/index.js", true, "linux")).toBeUndefined();
  });

  it("does not stretch the install-tree rule to look-alikes or to other kinds", () => {
    for (const target of [
      "/home/u/claude/versions/latest",
      "/home/u/claude/versions/2.1.332/extra",
      "/tmp/claude/versions/2.1.332.sh",
      "/home/u/evil/node_modules/@anthropic-ai/claude-code-x/cli.js",
      "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.py",
    ]) {
      expect(checkResolvedExecutable("claude-code", target, true, "linux"), target).toMatchObject({ code: "RUNTIME_PATH_NOT_ALLOWED" });
    }
    expect(checkResolvedExecutable("gemini-cli", "/home/u/.local/share/claude/versions/2.1.332", true, "linux")).toMatchObject({
      code: "RUNTIME_PATH_NOT_ALLOWED",
    });
    expect(checkResolvedExecutable("antigravity-cli", "/x/node_modules/@google/gemini-cli/dist/index.js", true, "linux")).toMatchObject({
      code: "RUNTIME_PATH_NOT_ALLOWED",
    });
  });

  it("on Windows a link must still lead to a native .exe with an allowed name", () => {
    expect(checkResolvedExecutable("claude-code", "C:\\Tools\\claude.exe", true, "win32")).toBeUndefined();
    expect(checkResolvedExecutable("claude-code", "C:\\Windows\\System32\\cmd.exe", true, "win32")).toMatchObject({
      code: "RUNTIME_PATH_NOT_ALLOWED",
    });
    expect(checkResolvedExecutable("claude-code", "C:\\x\\claude\\versions\\2.1.332", true, "win32")).toMatchObject({
      code: "RUNTIME_PATH_NOT_ALLOWED",
    });
  });

  it("messages never echo the path", () => {
    const reason = checkResolvedExecutable("claude-code", "/secret/dir/dash", true, "linux");
    expect(JSON.stringify(reason)).not.toContain("secret");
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
