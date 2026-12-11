import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { describeSchedulerError } from "../../../src/server/application/orchestration/schedulerErrors.js";
import { SRC, parse } from "../../helpers/astKit.js";

const RUN_ID = "0b3c2f6e-6f1c-4d57-9d2a-5a1f6a3f2c11";

describe("what the log may say about a scheduler failure", () => {
  it("keeps the kind of error, a database-style code and the run id, and nothing else", () => {
    const error = Object.assign(new Error("UNIQUE failed at /home/someone/secret project/file.txt: token=abc"), {
      name: "SqliteError",
      code: "SQLITE_CONSTRAINT_TRIGGER",
    });
    const report = describeSchedulerError(error, { runId: RUN_ID });
    expect(report).toEqual({ errorName: "SqliteError", errorCode: "SQLITE_CONSTRAINT_TRIGGER", runId: RUN_ID });
    expect(JSON.stringify(report)).not.toMatch(/someone|secret|token|file\.txt/);
  });

  it("drops a name, a code or a run id that could carry content", () => {
    const hostile = Object.assign(new Error("m"), { name: "x /etc/passwd", code: "ENOENT: /home/a/b" });
    expect(describeSchedulerError(hostile, { runId: "/home/a/b" })).toEqual({ errorName: "Error" });
    expect(describeSchedulerError("a string with /home/a/b")).toEqual({ errorName: "Error" });
    expect(describeSchedulerError(null)).toEqual({ errorName: "Error" });
    expect(describeSchedulerError(undefined, {})).toEqual({ errorName: "Error" });
  });
});

describe("bootstrap/main.ts wires the scheduler's failures to the logger", () => {
  const source = parse(fs.readFileSync(path.join(SRC, "bootstrap/main.ts"), "utf8"));

  it("passes `orchestration.onError` to createContainer and reduces every error with describeSchedulerError before it is logged", () => {
    let onErrorInOrchestration = false;
    const reducedCalls: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === "orchestration" && ts.isObjectLiteralExpression(node.initializer)) {
        onErrorInOrchestration = node.initializer.properties.some((property) => property.name?.getText(source) === "onError");
      }
      if (ts.isCallExpression(node) && node.expression.getText(source) === "describeSchedulerError") reducedCalls.push(node.parent.getText(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(onErrorInOrchestration).toBe(true);
    expect(reducedCalls.length).toBeGreaterThanOrEqual(2);
    const logged = fs.readFileSync(path.join(SRC, "bootstrap/main.ts"), "utf8");
    expect(logged).not.toMatch(/logSchedulerError[^\n]*\{ err:/);
  });
});
