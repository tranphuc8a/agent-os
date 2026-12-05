import { describe, expect, it } from "vitest";
import { DEFAULT_PORT, loadConfig } from "../../../src/server/bootstrap/config.js";

describe("loadConfig", () => {
  it("defaults to loopback on port 4317", () => {
    expect(loadConfig({})).toMatchObject({ host: "127.0.0.1", port: DEFAULT_PORT });
    expect(DEFAULT_PORT).toBe(4317);
  });

  it("reads AGENT_OS_PORT", () => {
    expect(loadConfig({ AGENT_OS_PORT: "5000" }).port).toBe(5000);
  });

  it("ignores any host setting", () => {
    expect(loadConfig({ AGENT_OS_HOST: "0.0.0.0", HOST: "0.0.0.0" }).host).toBe("127.0.0.1");
  });

  it.each(["abc", "0", "70000", "1.5", "-1", "1e3", "0x10", " 80 ", "65536"])("rejects invalid port %s", (port) => {
    expect(() => loadConfig({ AGENT_OS_PORT: port })).toThrow(/AGENT_OS_PORT/);
  });
});
