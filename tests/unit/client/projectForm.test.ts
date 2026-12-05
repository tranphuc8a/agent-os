import { describe, expect, it } from "vitest";
import { MESSAGES } from "../../../src/client/api/client.js";
import {
  buildCreateInput,
  buildUpdateInput,
  describeFormFailure,
  EMPTY_FORM,
  firstInvalidField,
  formFromProject,
  metadataFromRows,
  METADATA_INVALID_TEXT,
  METADATA_KEY_DUPLICATE_TEXT,
  METADATA_KEY_MISSING_TEXT,
  NAME_CONTROL_TEXT,
  NAME_REQUIRED_TEXT,
  NAME_TOO_LONG_TEXT,
  newRow,
  PATH_CONTROL_TEXT,
  PATH_REQUIRED_TEXT,
  PATH_TOO_LONG_TEXT,
  SERVER_PATH_HINT,
  sameMetadata,
  type FormValues,
  type MetadataRow,
} from "../../../src/client/features/projects/projectForm.js";
import { FORBIDDEN_LOCATION_TEXT } from "../../../src/client/features/projects/projectModel.js";
import { makeProject } from "./projectsTestKit.js";

const row = (key: string, value: string, rowId = key || "blank"): MetadataRow => ({
  ...newRow(rowId),
  key,
  value,
  raw: value,
});

function form(partial: Partial<FormValues> = {}): FormValues {
  return { name: "Demo", workspacePath: "/work/demo", rows: [], ...partial };
}

let counter = 0;
const nextId = () => `r${String(++counter)}`;

describe("metadataFromRows", () => {
  it("builds an object from the rows, trims keys and ignores blank rows", () => {
    expect(metadataFromRows([row(" team ", "web"), row("", "", "blank")])).toEqual({
      ok: true,
      metadata: { team: "web" },
    });
  });

  it("rejects a value without a key and duplicate keys", () => {
    expect(metadataFromRows([row("", "x", "a")])).toEqual({ ok: false, error: METADATA_KEY_MISSING_TEXT });
    expect(metadataFromRows([row("k", "1", "a"), row("k ", "2", "b")])).toEqual({
      ok: false,
      error: METADATA_KEY_DUPLICATE_TEXT,
    });
  });

  it("rejects forbidden keys without polluting the prototype", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      expect(metadataFromRows([row(key, "x")])).toEqual({ ok: false, error: METADATA_INVALID_TEXT });
    }
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("rejects metadata over the byte limit", () => {
    expect(metadataFromRows([row("blob", "x".repeat(17 * 1024))])).toEqual({ ok: false, error: METADATA_INVALID_TEXT });
  });
});

describe("buildCreateInput", () => {
  it("returns the trimmed name, the path exactly as typed and no metadata key when there is none", () => {
    expect(buildCreateInput(form({ name: "  Demo  ", workspacePath: "/work/demo " }))).toEqual({
      kind: "ok",
      input: { name: "Demo", workspacePath: "/work/demo " },
    });
  });

  it("includes metadata when rows exist", () => {
    expect(buildCreateInput(form({ rows: [row("env", "dev")] }))).toEqual({
      kind: "ok",
      input: { name: "Demo", workspacePath: "/work/demo", metadata: { env: "dev" } },
    });
  });

  it("maps every shape problem to a field error", () => {
    expect(buildCreateInput(EMPTY_FORM)).toEqual({
      kind: "invalid",
      errors: { name: NAME_REQUIRED_TEXT, workspacePath: PATH_REQUIRED_TEXT },
    });
    expect(buildCreateInput(form({ name: "a".repeat(121) }))).toMatchObject({
      kind: "invalid",
      errors: { name: NAME_TOO_LONG_TEXT },
    });
    expect(buildCreateInput(form({ name: "bad\u0000name", workspacePath: "/x\u0007" }))).toMatchObject({
      kind: "invalid",
      errors: { name: NAME_CONTROL_TEXT, workspacePath: PATH_CONTROL_TEXT },
    });
    expect(buildCreateInput(form({ workspacePath: `/${"a".repeat(4096)}` }))).toMatchObject({
      kind: "invalid",
      errors: { workspacePath: PATH_TOO_LONG_TEXT },
    });
    expect(buildCreateInput(form({ rows: [row("", "v", "z")] }))).toMatchObject({
      kind: "invalid",
      errors: { metadata: METADATA_KEY_MISSING_TEXT },
    });
  });

  it("does not judge whether the path is absolute (the backend decides)", () => {
    expect(buildCreateInput(form({ workspacePath: "relative/dir" })).kind).toBe("ok");
  });
});

describe("firstInvalidField", () => {
  it("follows the visual order of the form", () => {
    expect(firstInvalidField({ metadata: "m", workspacePath: "p" })).toBe("workspacePath");
    expect(firstInvalidField({ name: "n", metadata: "m" })).toBe("name");
    expect(firstInvalidField({})).toBeUndefined();
  });
});

describe("edit form", () => {
  const project = makeProject({ metadata: { team: "web", retries: 3, nested: { a: [1] } } });

  it("turns metadata into rows, locking values that are not strings", () => {
    const values = formFromProject(project, nextId);
    expect(values.name).toBe(project.name);
    expect(values.workspacePath).toBe(project.workspacePath);
    expect(values.rows.map((r) => [r.key, r.value, r.locked])).toEqual([
      ["team", "web", false],
      ["retries", "3", true],
      ["nested", '{"a":[1]}', true],
    ]);
  });

  it("round-trips unchanged metadata and reports nothing to save", () => {
    expect(buildUpdateInput(project, formFromProject(project, nextId))).toEqual({ kind: "unchanged" });
  });

  it("sends only the changed fields together with the version the edit started from", () => {
    const values = { ...formFromProject(project, nextId), name: "Mới" };
    expect(buildUpdateInput(project, values)).toEqual({
      kind: "ok",
      input: { projectId: project.projectId, expectedUpdatedAt: project.updatedAt, name: "Mới" },
    });
    const moved = { ...formFromProject(project, nextId), workspacePath: "/work/other" };
    expect(buildUpdateInput(project, moved)).toMatchObject({ kind: "ok", input: { workspacePath: "/work/other" } });
  });

  it("keeps locked values intact when another metadata row changes", () => {
    const values = formFromProject(project, nextId);
    const edited = { ...values, rows: values.rows.map((r) => (r.key === "team" ? { ...r, value: "api", raw: "api" } : r)) };
    expect(buildUpdateInput(project, edited)).toMatchObject({
      kind: "ok",
      input: { metadata: { team: "api", retries: 3, nested: { a: [1] } } },
    });
  });

  it("can clear all metadata", () => {
    const values = { ...formFromProject(project, nextId), rows: [] };
    expect(buildUpdateInput(project, values)).toMatchObject({ kind: "ok", input: { metadata: {} } });
  });

  it("reports invalid fields instead of building a request", () => {
    const values = { ...formFromProject(project, nextId), name: "  " };
    expect(buildUpdateInput(project, values)).toEqual({ kind: "invalid", errors: { name: NAME_REQUIRED_TEXT } });
  });

  it("compares metadata independent of key order", () => {
    expect(sameMetadata({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(sameMetadata({ a: 1 }, { a: "1" })).toBe(false);
  });
});

describe("describeFormFailure", () => {
  const base = { message: MESSAGES.api_error, retryable: false } as const;

  it("flags a conflict so the UI can offer a reload", () => {
    const failure = describeFormFailure({ kind: "api_error", code: "PROJECT_CONFLICT", ...base });
    expect(failure.conflict).toBe(true);
    expect(failure.summary).toContain("Hãy tải lại");
    expect(failure.fields).toEqual({});
  });

  it("shows the fixed forbidden-location message on the path field", () => {
    const failure = describeFormFailure({ kind: "api_error", code: "PROJECT_WORKSPACE_FORBIDDEN", ...base });
    expect(failure.fields).toEqual({ workspacePath: FORBIDDEN_LOCATION_TEXT });
    expect(failure.summary).toBe(FORBIDDEN_LOCATION_TEXT);
    expect(failure.conflict).toBe(false);
  });

  it("attaches the path hint to a server-side validation failure", () => {
    const failure = describeFormFailure({ kind: "api_error", code: "VALIDATION_FAILED", ...base });
    expect(failure.conflict).toBe(false);
    expect(failure.fields).toEqual({ workspacePath: SERVER_PATH_HINT });
  });
});
