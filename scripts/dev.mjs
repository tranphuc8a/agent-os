import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

function bin(pkg, file) {
  return join(dirname(require.resolve(`${pkg}/package.json`)), file);
}

const children = [
  [bin("tsx", "dist/cli.mjs"), "watch", "src/server/bootstrap/main.ts"],
  [bin("vite", "bin/vite.js")],
].map((args) => spawn(process.execPath, args, { stdio: "inherit" }));

let stopping = false;
let exitCode = 0;
const alive = new Set(children);

function kill(child) {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") {
    // child.kill() would leave grandchildren (tsx watch's node) running.
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

function stopAll(code) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of alive) kill(child);
  if (alive.size === 0) process.exit(exitCode);
}

for (const child of children) {
  child.on("exit", (code) => {
    alive.delete(child);
    if (!stopping) stopAll(code ?? 1);
    else if (alive.size === 0) process.exit(exitCode);
  });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { stopAll(0); });
