import { defineConfig } from "@playwright/test";

const port = process.env["AGENT_OS_PORT"] ?? "4317";

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  forbidOnly: Boolean(process.env["CI"]),
  use: { baseURL: `http://127.0.0.1:${port}` },
});
