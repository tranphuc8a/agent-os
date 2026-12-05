import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  archiveProjectInputSchema,
  createProjectInputSchema,
  PROJECT_METADATA_MAX_BYTES,
  PROJECT_NAME_MAX_LENGTH,
  projectErrorCodeSchema,
  projectSchema,
  searchProjectsQuerySchema,
  updateProjectInputSchema,
  validateProjectMetadata,
  validateWorkspaceInputSchema,
  workspaceAccessibilitySchema,
} from "../../../src/shared/contracts/index.js";

const valid = { name: "Demo", workspacePath: "/work/demo" };

describe("createProjectInputSchema", () => {
  it("trims the name and accepts optional metadata", () => {
    const parsed = createProjectInputSchema.parse({ ...valid, name: "  Dự án 1  ", metadata: { owner: "a" } });
    expect(parsed.name).toBe("Dự án 1");
    expect(parsed.metadata).toEqual({ owner: "a" });
  });

  it("rejects empty, whitespace-only and over-long names (1-120 after trim)", () => {
    expect(createProjectInputSchema.safeParse({ ...valid, name: "" }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, name: "   " }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, name: "a".repeat(PROJECT_NAME_MAX_LENGTH) }).success).toBe(true);
    expect(createProjectInputSchema.safeParse({ ...valid, name: "a".repeat(PROJECT_NAME_MAX_LENGTH + 1) }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, name: ` ${"a".repeat(PROJECT_NAME_MAX_LENGTH)} ` }).success).toBe(true);
  });

  it("rejects control characters in the name and NUL/control characters or excess length in the path", () => {
    expect(createProjectInputSchema.safeParse({ ...valid, name: "a\nb" }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, workspacePath: "/a\u0000b" }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, workspacePath: "/a\nb" }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, workspacePath: `/${"a".repeat(4096)}` }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, workspacePath: "" }).success).toBe(false);
  });

  it("is strict: unknown fields (e.g. a browser-supplied canonical path) are rejected", () => {
    expect(createProjectInputSchema.safeParse({ ...valid, canonicalPath: "/x" }).success).toBe(false);
    expect(createProjectInputSchema.safeParse({ ...valid, lifecycle: "active" }).success).toBe(false);
  });
});

describe("project metadata", () => {
  it("accepts nested JSON objects", () => {
    expect(validateProjectMetadata({ a: 1, b: { c: [true, null, "x"] } })).toBeUndefined();
    expect(validateProjectMetadata({})).toBeUndefined();
  });

  it("rejects non-objects", () => {
    for (const bad of [null, [], "x", 1, undefined]) expect(validateProjectMetadata(bad)).toBeDefined();
  });

  it("rejects forbidden keys at any depth, including an own __proto__ made by JSON.parse", () => {
    expect(validateProjectMetadata(JSON.parse('{"__proto__":{"x":1}}'))).toBeDefined();
    expect(validateProjectMetadata({ ok: { constructor: 1 } })).toBeDefined();
    expect(validateProjectMetadata({ list: [{ prototype: 1 }] })).toBeDefined();
  });

  it("rejects more than 16 KiB and too deep nesting", () => {
    expect(validateProjectMetadata({ blob: "x".repeat(PROJECT_METADATA_MAX_BYTES) })).toBeDefined();
    expect(validateProjectMetadata({ blob: "x".repeat(PROJECT_METADATA_MAX_BYTES - 20) })).toBeUndefined();
    let nested: Record<string, unknown> = {};
    for (let i = 0; i < 12; i += 1) nested = { n: nested };
    expect(validateProjectMetadata(nested)).toBeDefined();
  });

  it("counts bytes, not characters", () => {
    expect(validateProjectMetadata({ blob: "đ".repeat(PROJECT_METADATA_MAX_BYTES / 2) })).toBeDefined();
  });

  it("rejects non-JSON values (class instances, non-finite numbers)", () => {
    expect(validateProjectMetadata({ d: new Date() })).toBeDefined();
    expect(validateProjectMetadata({ n: Number.POSITIVE_INFINITY })).toBeDefined();
  });
});

describe("updateProjectInputSchema", () => {
  const base = { projectId: randomUUID(), expectedUpdatedAt: "2026-12-05T10:00:00.000Z" };

  it("needs expectedUpdatedAt and at least one change", () => {
    expect(updateProjectInputSchema.safeParse({ ...base, name: "New" }).success).toBe(true);
    expect(updateProjectInputSchema.safeParse(base).success).toBe(false);
    expect(updateProjectInputSchema.safeParse({ projectId: base.projectId, name: "New" }).success).toBe(false);
  });

  it("is strict", () => {
    expect(updateProjectInputSchema.safeParse({ ...base, name: "New", lifecycle: "archived" }).success).toBe(false);
  });
});

describe("other operation inputs", () => {
  it("archive and validate need a UUID projectId and nothing else", () => {
    expect(archiveProjectInputSchema.safeParse({ projectId: randomUUID() }).success).toBe(true);
    expect(archiveProjectInputSchema.safeParse({ projectId: "x" }).success).toBe(false);
    expect(validateWorkspaceInputSchema.safeParse({ projectId: randomUUID(), path: "/x" }).success).toBe(false);
  });

  it("search query allows only q, lifecycle and a bounded numeric limit", () => {
    expect(searchProjectsQuerySchema.parse({ q: " demo ", lifecycle: "active", limit: "5" })).toEqual({
      q: "demo",
      lifecycle: "active",
      limit: 5,
    });
    expect(searchProjectsQuerySchema.safeParse({ lifecycle: "deleted" }).success).toBe(false);
    expect(searchProjectsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(searchProjectsQuerySchema.safeParse({ limit: "201" }).success).toBe(false);
    expect(searchProjectsQuerySchema.safeParse({ other: "x" }).success).toBe(false);
  });
});

describe("enums", () => {
  it("accessibility uses exactly the design values", () => {
    expect(workspaceAccessibilitySchema.options).toEqual([
      "available",
      "invalid",
      "inaccessible",
      "outside_granted_scope",
      "unknown",
    ]);
  });

  it("error codes include the stable design codes", () => {
    for (const code of [
      "PROJECT_WORKSPACE_INVALID",
      "PROJECT_WORKSPACE_INACCESSIBLE",
      "PROJECT_WORKSPACE_UNKNOWN",
      "PROJECT_OUTSIDE_SCOPE",
      "PROJECT_SYMLINK_BLOCKED",
      "PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED",
      "PROJECT_ARCHIVE_REQUIRED",
      "PROJECT_PATH_CHANGED",
    ]) {
      expect(projectErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it("projectSchema round-trips a project", () => {
    const now = "2026-12-05T10:00:00.000Z";
    const project = {
      projectId: randomUUID(),
      name: "n",
      workspacePath: "/w",
      metadata: {},
      lifecycle: "draft",
      accessibility: "unknown",
      accessibilityCheckedAt: now,
      accessibilityEvidence: [{ source: "s", occurredAt: now, status: "unknown" }],
      createdAt: now,
      updatedAt: now,
    };
    expect(projectSchema.parse(project)).toEqual(project);
  });
});
