import { describe, expect, it } from "vitest";
import { buildRuntimeEnv, RuntimeEnvError } from "../../../../src/server/infrastructure/process/runtimeEnv.js";

const parent = {
  PATH: "/usr/bin",
  HOME: "/home/someone",
  LANG: "en_US.UTF-8",
  LC_ALL: "C",
  XDG_CONFIG_HOME: "/cfg",
  CLAUDE_CONFIG_DIR: "/claude-cfg",
  TMPDIR: "/tmp",
  ANTHROPIC_API_KEY: "sk-secret",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  NODE_OPTIONS: "--inspect",
  GITHUB_TOKEN: "gh-secret",
  EMPTY: undefined,
};

describe("buildRuntimeEnv", () => {
  it("copies only allow-listed variables", () => {
    const env = buildRuntimeEnv(parent, { caseInsensitive: false });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/someone",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      XDG_CONFIG_HOME: "/cfg",
      CLAUDE_CONFIG_DIR: "/claude-cfg",
      TMPDIR: "/tmp",
    });
  });

  it("passes through only the credentials the caller names", () => {
    const env = buildRuntimeEnv(parent, {
      caseInsensitive: false,
      passthrough: ["ANTHROPIC_API_KEY"],
    });
    expect(env["ANTHROPIC_API_KEY"]).toBe("sk-secret");
    expect(env).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
    expect(env).not.toHaveProperty("GITHUB_TOKEN");
  });

  it("lets explicit values win and never copies undefined or NUL values", () => {
    const env = buildRuntimeEnv(
      { ...parent, TEMP: "bad\0value" },
      { caseInsensitive: false, set: { HOME: "/override", CUSTOM: "1" } },
    );
    expect(env["HOME"]).toBe("/override");
    expect(env["CUSTOM"]).toBe("1");
    expect(env).not.toHaveProperty("TEMP");
    expect(env).not.toHaveProperty("EMPTY");
  });

  it("matches names case-insensitively with Windows semantics", () => {
    const env = buildRuntimeEnv(
      { Path: "C:\\Windows", SYSTEMROOT: "C:\\Windows", SECRET: "x", appdata: "C:\\Users\\a" },
      { caseInsensitive: true, set: { PATH: "C:\\Bin" } },
    );
    expect(env).toEqual({ SYSTEMROOT: "C:\\Windows", appdata: "C:\\Users\\a", PATH: "C:\\Bin" });
  });

  it("does not treat names case-insensitively on POSIX", () => {
    expect(buildRuntimeEnv({ path: "x", Home: "y" }, { caseInsensitive: false })).toEqual({});
  });

  it("rejects invalid names and values in caller-supplied entries", () => {
    expect(() => buildRuntimeEnv({}, { passthrough: ["BAD NAME"] })).toThrow(RuntimeEnvError);
    expect(() => buildRuntimeEnv({}, { set: { "A=B": "x" } })).toThrow(RuntimeEnvError);
    expect(() => buildRuntimeEnv({}, { set: { OK: "a\0b" } })).toThrow(RuntimeEnvError);
  });

  it("does not mutate the parent environment", () => {
    const copy = { ...parent };
    buildRuntimeEnv(parent, { set: { X: "1" } });
    expect(parent).toEqual(copy);
  });
});
