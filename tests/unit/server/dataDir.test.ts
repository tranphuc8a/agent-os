import { describe, expect, it } from "vitest";
import { loadConfig, resolveDataDir } from "../../../src/server/bootstrap/config.js";

describe("resolveDataDir", () => {
  it("uses AGENT_OS_DATA_DIR when absolute (posix)", () => {
    expect(resolveDataDir({ AGENT_OS_DATA_DIR: "/srv/aos" }, "linux", "/home/u")).toBe("/srv/aos");
  });

  it("uses AGENT_OS_DATA_DIR when absolute (windows)", () => {
    expect(resolveDataDir({ AGENT_OS_DATA_DIR: "D:\\data\\aos" }, "win32", "C:\\Users\\u")).toBe("D:\\data\\aos");
  });

  it.each([
    ["linux", "relative/dir"],
    ["linux", "./x"],
    ["win32", "relative\\dir"],
  ] as const)("rejects non-absolute AGENT_OS_DATA_DIR on %s: %s", (platform, dir) => {
    expect(() => resolveDataDir({ AGENT_OS_DATA_DIR: dir }, platform, "/home/u")).toThrow(/AGENT_OS_DATA_DIR/);
  });

  it("linux: XDG_DATA_HOME wins over the home default", () => {
    expect(resolveDataDir({ XDG_DATA_HOME: "/xdg" }, "linux", "/home/u")).toBe("/xdg/agent-os");
  });

  it("linux: falls back to ~/.local/share/agent-os", () => {
    expect(resolveDataDir({}, "linux", "/home/u")).toBe("/home/u/.local/share/agent-os");
  });

  it("linux: ignores a relative XDG_DATA_HOME", () => {
    expect(resolveDataDir({ XDG_DATA_HOME: "rel" }, "linux", "/home/u")).toBe("/home/u/.local/share/agent-os");
  });

  it("other platforms (darwin) use the XDG-style default", () => {
    expect(resolveDataDir({}, "darwin", "/Users/u")).toBe("/Users/u/.local/share/agent-os");
  });

  it("windows: uses %APPDATA%", () => {
    expect(resolveDataDir({ APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "win32", "C:\\Users\\u")).toBe(
      "C:\\Users\\u\\AppData\\Roaming\\agent-os",
    );
  });

  it("windows: falls back to homedir-based path when APPDATA is missing", () => {
    expect(resolveDataDir({}, "win32", "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Roaming\\agent-os");
  });

  it("empty AGENT_OS_DATA_DIR is treated as unset", () => {
    expect(resolveDataDir({ AGENT_OS_DATA_DIR: "" }, "linux", "/home/u")).toBe("/home/u/.local/share/agent-os");
  });
});

describe("loadConfig data location", () => {
  it("exposes dataDir and dbPath with agent-os.db inside", () => {
    const config = loadConfig({ AGENT_OS_DATA_DIR: "/srv/aos" }, { platform: "linux" });
    expect(config.dataDir).toBe("/srv/aos");
    expect(config.dbPath).toBe("/srv/aos/agent-os.db");
    expect(config.host).toBe("127.0.0.1");
  });

  it("builds a windows dbPath with backslashes", () => {
    const config = loadConfig({}, { platform: "win32", homedir: "C:\\Users\\u" });
    expect(config.dbPath).toBe("C:\\Users\\u\\AppData\\Roaming\\agent-os\\agent-os.db");
  });

  it("propagates a bad AGENT_OS_DATA_DIR error", () => {
    expect(() => loadConfig({ AGENT_OS_DATA_DIR: "nope" })).toThrow(/AGENT_OS_DATA_DIR/);
  });
});
