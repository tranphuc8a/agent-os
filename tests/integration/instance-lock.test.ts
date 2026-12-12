import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireInstance, StartupRefusedError } from "../../src/server/bootstrap/instanceGuard.js";
import { acquireInstanceLock, InstanceLockedError, INSTANCE_LOCK_FILE_NAME } from "../../src/server/infrastructure/sqlite/instanceLock.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { waitFor } from "../helpers/processKit.js";

const FIXTURE = path.resolve(import.meta.dirname, "../fixtures/hold-instance-lock.mjs");
const MAIN = path.resolve(import.meta.dirname, "../../src/server/bootstrap/main.ts");

const dirs: TempDir[] = [];
const children: ChildProcess[] = [];
const servers: net.Server[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => { resolve(); }));
  for (const dir of dirs.splice(0)) dir.cleanup();
});

const freshDir = (): string => {
  const dir = makeTempDir("agent-os-lock-");
  dirs.push(dir);
  return dir.root;
};

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => { resolve(); }));
  return port;
}

async function occupy(): Promise<number> {
  const server = net.createServer();
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  return (server.address() as net.AddressInfo).port;
}

function output(child: ChildProcess): { stdout: () => string; stderr: () => string } {
  let out = "";
  let err = "";
  child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { err += chunk.toString(); });
  return { stdout: () => out, stderr: () => err };
}

const spawnTsx = (args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess => {
  const child = spawn(process.execPath, ["--import", "tsx", ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  return child;
};

describe("the instance lock of the data directory", () => {
  it("is exclusive in the process, refuses a second holder at once and is given back by release (idempotent)", () => {
    const dir = freshDir();
    const first = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    first.release();
    first.release();
    const again = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    again.release();
    expect(fs.existsSync(path.join(dir, INSTANCE_LOCK_FILE_NAME))).toBe(true);
  });

  it("leaves the data database alone: the holder can keep writing it", () => {
    const dir = freshDir();
    const lock = acquireInstanceLock(dir);
    expect(fs.existsSync(path.join(dir, "agent-os.db"))).toBe(false);
    lock.release();
  });
});

describe("acquireInstance, before anything is opened", () => {
  it("refuses a second backend on the same directory with a message that says what to do, and changes nothing", async () => {
    const dir = freshDir();
    const port = await freePort();
    const first = await acquireInstance({ dataDir: dir, host: "127.0.0.1", port });
    const second = acquireInstance({ dataDir: dir, host: "127.0.0.1", port: await freePort() });
    await expect(second).rejects.toBeInstanceOf(StartupRefusedError);
    await expect(second).rejects.toThrow(/another agent-os process already uses this data directory/);
    expect(fs.readdirSync(dir).filter((name) => name.startsWith("agent-os.db"))).toEqual([]);
    first.release();
  });

  it("refuses a port that is already in use and gives the directory back", async () => {
    const dir = freshDir();
    const port = await occupy();
    await expect(acquireInstance({ dataDir: dir, host: "127.0.0.1", port })).rejects.toThrow(/port \d+ is already in use/);
    const lock = acquireInstanceLock(dir);
    lock.release();
  });

  it("returns the lock when the directory and the port are free", async () => {
    const dir = freshDir();
    const lock = await acquireInstance({ dataDir: dir, host: "127.0.0.1", port: await freePort() });
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    lock.release();
  });
});

describe.skipIf(isWindows)("across processes", () => {
  it("a lock held by another process refuses this one, and dies with that process even when it is killed", async () => {
    const dir = freshDir();
    const holder = spawnTsx([FIXTURE, dir]);
    const seen = output(holder);
    await waitFor(() => seen.stdout().includes("LOCKED"), "the holder to take the lock", 60_000);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.once("exit", resolve));
    const lock = acquireInstanceLock(dir);
    lock.release();
  }, 90_000);

  it("a second backend (the real entry point) on the same data directory exits with a clear message before it recovers anything, and the first goes on", async () => {
    const dir = freshDir();
    const env = { AGENT_OS_DATA_DIR: path.join(dir, "data"), NODE_ENV: "test" };
    const first = spawnTsx([MAIN], { ...env, AGENT_OS_PORT: String(await freePort()) });
    const firstSeen = output(first);
    await waitFor(() => firstSeen.stdout().includes("Server listening") || first.exitCode !== null, "the first backend to listen", 90_000);
    expect(first.exitCode).toBeNull();
    const second = spawnTsx([MAIN], { ...env, AGENT_OS_PORT: String(await freePort()) });
    const secondSeen = output(second);
    const code = await new Promise<number | null>((resolve) => second.once("exit", resolve));
    expect(code).toBe(1);
    expect(secondSeen.stderr()).toContain("another agent-os process already uses this data directory");
    expect(secondSeen.stdout()).not.toMatch(/persistence ready|orchestration recovery|sessionsFailedAfterRestart/);
    expect(first.exitCode).toBeNull();
  }, 180_000);
});
