import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Architecture rules of MOD-06 (CE-007, design §2/§6, ADR 0014): a message is data. The module stores it and reports
 * transport evidence; it never changes task/session/run state, never grants permission and never executes anything.
 */
const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/server");

const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });

const codeOf = (file: string): string =>
  fs
    .readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

const collaborationFiles = [
  ...files(path.join(SRC, "application/collaboration")),
  ...files(path.join(SRC, "domain/collaboration")),
  path.join(SRC, "http/collaboration.ts"),
  path.join(SRC, "infrastructure/sqlite/collaborationRepository.ts"),
];

type Import = { names: string[]; from: string };

function importsOf(file: string): Import[] {
  const found: Import[] = [];
  const pattern = /import\s+(?:type\s+)?(?:\{([^}]*)\}|\*\s+as\s+\w+|\w+)\s+from\s+"([^"]+)"/g;
  for (const match of codeOf(file).matchAll(pattern)) {
    const names = (match[1] ?? "")
      .split(",")
      .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0] ?? "")
      .filter((name) => name !== "");
    found.push({ names, from: match[2] ?? "" });
  }
  return found;
}

describe("MOD-06 source scan", () => {
  it("sees the whole module", () => {
    expect(collaborationFiles.length).toBeGreaterThan(10);
    for (const file of collaborationFiles) expect(fs.existsSync(file), file).toBe(true);
  });

  it("only READS tasks, sessions and agents: nothing but find* functions of their repositories, and none of their use cases", () => {
    const readOnly = new Map<string, readonly string[]>([
      ["taskRepository", ["findTask"]],
      ["sessionRepository", ["findSession"]],
      ["agentRepository", ["findAgent"]],
    ]);
    for (const file of collaborationFiles) {
      for (const imported of importsOf(file)) {
        const repository = [...readOnly.keys()].find((name) => imported.from.endsWith(`/${name}.js`));
        if (repository !== undefined) {
          for (const name of imported.names) expect(readOnly.get(repository), `${file}: ${name}`).toContain(name);
        }
        expect(imported.from, file).not.toMatch(/application\/(tasks|sessions|agents|projects|runtime|permissions)\//);
        expect(imported.from, file).not.toMatch(/\/(tasks|sessions|agents|projects|runtime|permissions)\/[A-Za-z]+\.js$/);
      }
    }
  });

  it("has no path to a shell, the filesystem, a process, the permission service or the workspace guard", () => {
    const forbidden = /node:child_process|node:fs|node:net|node:http|\bspawn\b|\bexec(Sync|File)?\b|authorization|approvalGate|workspaceGuard|checkWorkspaceAccess|\benforce\b|infrastructure\/(process|filesystem|runtime-adapters)/;
    for (const file of collaborationFiles) expect(codeOf(file), file).not.toMatch(forbidden);
  });

  it("does not write to task, session, approval or event tables directly", () => {
    const writes = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(tasks|task_|sessions|session_|approvals|approval_|agents|projects|workspace_grants|commands|events)\b/i;
    for (const file of collaborationFiles) expect(codeOf(file), file).not.toMatch(writes);
  });

  it("never updates or deletes its own rows: the repository only inserts", () => {
    const source = codeOf(path.join(SRC, "infrastructure/sqlite/collaborationRepository.ts"));
    expect(source).not.toMatch(/\bUPDATE\s+\w+\s+SET\b/i);
    expect(source).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(source).not.toMatch(/INSERT\s+OR\s+(REPLACE|IGNORE)/i);
  });

  it("the HTTP file registers reads only and never reaches the agent path or the evidence recorder", () => {
    const source = codeOf(path.join(SRC, "http/collaboration.ts"));
    expect(source).not.toMatch(/app\.(post|put|patch|delete)\b/);
    expect(source).toMatch(/app\.get/);
    expect(source).not.toMatch(/recordFromAgent|recordHandoffFromAgent|recordTransportEvidence|requestDeliveryAttempt|createFromUser/);
  });

  it("the browser commands only use the user path of the service", () => {
    const source = codeOf(path.join(SRC, "application/collaboration/collaborationCommands.ts"));
    expect(source).toMatch(/createFromUser/);
    expect(source).toMatch(/createHandoffFromUser/);
    expect(source).not.toMatch(/recordFromAgent|recordHandoffFromAgent|recordTransportEvidence|senderAgentId/);
  });

  it("no browser-reachable file hands out the agent path: only the service, the dispatcher and the module wiring know it", () => {
    const users = files(SRC)
      .filter((file) => /recordFromAgent|recordHandoffFromAgent/.test(codeOf(file)))
      .map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
      .sort();
    expect(users).toEqual(["src/server/application/collaboration/messageService.ts"]);
  });

  it("the shared contract has no field named after a sender kind, origin, or a writable state", () => {
    const source = codeOf(path.join(ROOT, "src/shared/contracts/collaboration.ts"));
    const inputBlock = /export const create(Message|Handoff)InputSchema[\s\S]*?\}\);/g;
    for (const block of source.match(inputBlock) ?? []) {
      expect(block).not.toMatch(/\b(origin|senderKind|senderRole|transportState|state|evidence|missingFields)\b/);
    }
  });
});
