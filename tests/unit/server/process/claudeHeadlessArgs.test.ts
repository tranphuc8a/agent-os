import { describe, expect, it } from "vitest";
import {
  buildClaudeHeadlessArgs,
  ClaudeArgsError,
  encodeUserMessage,
} from "../../../../src/server/infrastructure/process/claudeHeadlessArgs.js";

const SESSION_ID = "3f2b8c1e-5a47-4d0e-9b61-2c7e4a9d1f10";
const base = { session: { mode: "new", sessionId: SESSION_ID } } as const;
const dir = process.platform === "win32" ? "C:\\work\\extra" : "/work/extra";

describe("buildClaudeHeadlessArgs", () => {
  it("builds the safe default for a new session", () => {
    expect(buildClaudeHeadlessArgs(base)).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--session-id",
      SESSION_ID,
      "--permission-mode",
      "dontAsk",
      "--safe-mode",
      "--strict-mcp-config",
    ]);
  });

  it("builds a full resume invocation", () => {
    expect(
      buildClaudeHeadlessArgs({
        session: { mode: "resume", sessionId: SESSION_ID.toUpperCase() },
        model: "claude-sonnet-4-5",
        permissionMode: "plan",
        isolation: "exclude-user-settings",
        maxBudgetUsd: 0.25,
        addDirs: [dir],
        includePartialMessages: false,
      }),
    ).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--resume",
      SESSION_ID,
      "--model",
      "claude-sonnet-4-5",
      "--permission-mode",
      "plan",
      "--setting-sources",
      "project,local",
      "--strict-mcp-config",
      "--max-budget-usd",
      "0.25",
      "--add-dir",
      dir,
    ]);
  });

  it("adds no isolation flags only when explicitly asked", () => {
    const args = buildClaudeHeadlessArgs({ ...base, isolation: "none" });
    expect(args).not.toContain("--safe-mode");
    expect(args).not.toContain("--strict-mcp-config");
    expect(args).not.toContain("--setting-sources");
  });

  it("keeps the variadic --add-dir last and never includes a prompt", () => {
    const args = buildClaudeHeadlessArgs({ ...base, addDirs: [dir, `${dir}2`], maxBudgetUsd: 1 });
    expect(args.slice(-3)).toEqual(["--add-dir", dir, `${dir}2`]);
    expect(args).not.toContain("--system-prompt");
  });

  it("accepts model aliases and rejects anything else", () => {
    for (const model of ["haiku", "sonnet", "opus", "claude-opus-4-1", "claude-sonnet-4-5[1m]"]) {
      expect(buildClaudeHeadlessArgs({ ...base, model })).toContain(model);
    }
    for (const model of ["", "--dangerously-skip-permissions", "gpt-5", "claude-x; rm", "sonnet --x", "-p", "claude-"]) {
      expect(() => buildClaudeHeadlessArgs({ ...base, model })).toThrow(ClaudeArgsError);
    }
  });

  it("rejects permission modes outside the allow-list, including bypassPermissions", () => {
    for (const permissionMode of ["bypassPermissions", "yolo", "--x", ""]) {
      expect(() =>
        buildClaudeHeadlessArgs({ ...base, permissionMode: permissionMode as never }),
      ).toThrow(ClaudeArgsError);
    }
    for (const permissionMode of ["plan", "dontAsk", "acceptEdits", "manual", "auto"] as const) {
      expect(buildClaudeHeadlessArgs({ ...base, permissionMode })).toContain(permissionMode);
    }
  });

  it("rejects session ids that are not UUIDs", () => {
    for (const sessionId of ["", "abc", "--resume", `${SESSION_ID} --x`, `${SESSION_ID}\n`, "../x"]) {
      expect(() => buildClaudeHeadlessArgs({ session: { mode: "new", sessionId } })).toThrow(ClaudeArgsError);
    }
    expect(() =>
      buildClaudeHeadlessArgs({ session: { mode: "other", sessionId: SESSION_ID } as never }),
    ).toThrow(ClaudeArgsError);
  });

  it("rejects unknown isolation modes and bad budgets", () => {
    expect(() => buildClaudeHeadlessArgs({ ...base, isolation: "full" as never })).toThrow(ClaudeArgsError);
    for (const maxBudgetUsd of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e9]) {
      expect(() => buildClaudeHeadlessArgs({ ...base, maxBudgetUsd })).toThrow(ClaudeArgsError);
    }
  });

  it("rejects relative, empty and NUL-containing added directories", () => {
    for (const bad of ["relative/dir", "", `${dir}\0x`, "-rf"]) {
      expect(() => buildClaudeHeadlessArgs({ ...base, addDirs: [bad] })).toThrow(ClaudeArgsError);
    }
  });

  it("ignores unexpected extra properties instead of turning them into flags", () => {
    const args = buildClaudeHeadlessArgs({
      ...base,
      extraFlags: ["--dangerously-skip-permissions"],
    } as never);
    expect(args.join(" ")).not.toContain("dangerously");
  });
});

describe("encodeUserMessage", () => {
  it("produces one newline-terminated stream-json user turn", () => {
    expect(encodeUserMessage("hello")).toBe(
      '{"type":"user","message":{"role":"user","content":"hello"}}\n',
    );
  });

  it("escapes newlines and quotes so a turn is always exactly one line", () => {
    const encoded = encodeUserMessage('line1\nline2 "q" \u2028');
    expect(encoded.endsWith("\n")).toBe(true);
    expect(encoded.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(encoded)).toEqual({
      type: "user",
      message: { role: "user", content: 'line1\nline2 "q" \u2028' },
    });
  });

  it("rejects empty or non-string text", () => {
    expect(() => encodeUserMessage("")).toThrow(ClaudeArgsError);
    expect(() => encodeUserMessage(5 as never)).toThrow(ClaudeArgsError);
  });
});
