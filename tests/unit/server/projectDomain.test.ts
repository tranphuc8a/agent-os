import { describe, expect, it } from "vitest";
import { decideForTarget } from "../../../src/server/domain/projects/guard.js";
import {
  classifyRoot,
  classifyTarget,
  type PathObservation,
} from "../../../src/server/domain/projects/observation.js";
import { createPathPolicy } from "../../../src/server/domain/projects/pathPolicy.js";
import { buildSearchText, foldForSearch, nextUpdatedAt, searchTerms } from "../../../src/server/domain/projects/search.js";

const posix = createPathPolicy("linux");
const win = createPathPolicy("win32");

const dir = (canonicalPath: string, extra: Partial<Extract<PathObservation, { kind: "resolved" }>> = {}): PathObservation => ({
  kind: "resolved",
  canonicalPath,
  entry: "directory",
  readable: true,
  writable: true,
  links: [],
  ...extra,
});

describe("classifyRoot", () => {
  it("readable directory -> available with canonical root", () => {
    expect(classifyRoot(dir("/ws"), posix)).toMatchObject({ accessibility: "available", reason: "ok", code: null, canonicalRoot: "/ws" });
  });

  it("missing -> invalid; file -> invalid; denied/unreadable -> inaccessible", () => {
    const missing: PathObservation = { kind: "missing", canonicalAncestor: "/", ancestorIsDirectory: true, ancestorWritable: true, remainder: ["ws"], links: [] };
    expect(classifyRoot(missing, posix)).toMatchObject({ accessibility: "invalid", code: "PROJECT_WORKSPACE_INVALID" });
    expect(classifyRoot(dir("/ws", { entry: "other" }), posix)).toMatchObject({ accessibility: "invalid", reason: "not_directory" });
    expect(classifyRoot({ kind: "denied", links: [] }, posix)).toMatchObject({ accessibility: "inaccessible", code: "PROJECT_WORKSPACE_INACCESSIBLE" });
    expect(classifyRoot(dir("/ws", { readable: false }), posix)).toMatchObject({ accessibility: "inaccessible", canonicalRoot: "/ws" });
  });

  it("a filesystem root is never an acceptable workspace (it would grant everything)", () => {
    expect(classifyRoot(dir("/"), posix)).toMatchObject({ accessibility: "invalid", reason: "filesystem_root", code: "PROJECT_WORKSPACE_INVALID" });
    expect(classifyRoot(dir("C:\\"), win)).toMatchObject({ accessibility: "invalid", reason: "filesystem_root" });
    expect(classifyRoot(dir("/ws"), posix).accessibility).toBe("available");
  });

  it("unresolvable (loop, dangling, io) is unknown and never available", () => {
    for (const reason of ["symlink_loop", "dangling_symlink", "unsupported_link_target", "io_error"] as const) {
      const result = classifyRoot({ kind: "unresolvable", reason, links: [] }, posix);
      expect(result.accessibility).toBe("unknown");
      expect(result.canonicalRoot).toBeUndefined();
    }
    expect(classifyRoot({ kind: "unresolvable", reason: "symlink_loop", links: [] }, posix).code).toBe("PROJECT_SYMLINK_BLOCKED");
    expect(classifyRoot({ kind: "unresolvable", reason: "io_error", links: [] }, posix).code).toBe("PROJECT_WORKSPACE_UNKNOWN");
  });

  it("a root that now resolves elsewhere than the granted root is outside_granted_scope / PATH_CHANGED", () => {
    const result = classifyRoot(dir("/elsewhere"), posix, "/ws");
    expect(result).toMatchObject({ accessibility: "outside_granted_scope", reason: "path_changed", code: "PROJECT_PATH_CHANGED" });
    expect(classifyRoot(dir("/ws"), posix, "/ws").accessibility).toBe("available");
  });

  it("compares the granted root by the platform rules (win32 is case-insensitive)", () => {
    expect(classifyRoot(dir("C:\\WS"), win, "c:\\ws").accessibility).toBe("available");
    expect(classifyRoot(dir("/WS"), posix, "/ws").accessibility).toBe("outside_granted_scope");
  });
});

describe("classifyTarget", () => {
  it("existing target inside: read needs readable, write needs writable", () => {
    expect(classifyTarget(dir("/ws/a"), "/ws", "read", posix)).toMatchObject({ accessibility: "available", insideWorkspace: true, symlink: "none" });
    expect(classifyTarget(dir("/ws/a", { writable: false }), "/ws", "write", posix).accessibility).toBe("inaccessible");
    expect(classifyTarget(dir("/ws/a", { writable: false }), "/ws", "read", posix).accessibility).toBe("available");
    expect(classifyTarget(dir("/ws/a", { readable: false }), "/ws", "read", posix).accessibility).toBe("inaccessible");
  });

  it("outside target: outside_granted_scope, symlink blocked when a link was crossed", () => {
    const crossed = classifyTarget(dir("/other/x", { links: [{ at: "/ws/l", target: "/other" }] }), "/ws", "read", posix);
    expect(crossed).toMatchObject({ accessibility: "outside_granted_scope", insideWorkspace: false, symlink: "blocked" });
    const plain = classifyTarget(dir("/other/x"), "/ws", "read", posix);
    expect(plain).toMatchObject({ accessibility: "outside_granted_scope", symlink: "none" });
  });

  it("inside via link: symlink resolved", () => {
    const result = classifyTarget(dir("/ws/real", { links: [{ at: "/ws/l", target: "real" }] }), "/ws", "read", posix);
    expect(result).toMatchObject({ accessibility: "available", symlink: "resolved" });
  });

  it("missing target: create/write under a writable inside directory is available; read/destructive is invalid", () => {
    const missing: PathObservation = { kind: "missing", canonicalAncestor: "/ws/src", ancestorIsDirectory: true, ancestorWritable: true, remainder: ["new.txt"], links: [] };
    expect(classifyTarget(missing, "/ws", "create", posix)).toMatchObject({ accessibility: "available", canonicalPath: "/ws/src/new.txt" });
    expect(classifyTarget(missing, "/ws", "write", posix).accessibility).toBe("available");
    expect(classifyTarget(missing, "/ws", "read", posix)).toMatchObject({ accessibility: "invalid", reason: "target_missing" });
    expect(classifyTarget(missing, "/ws", "destructive", posix).accessibility).toBe("invalid");
    expect(classifyTarget({ ...missing, ancestorWritable: false }, "/ws", "create", posix).accessibility).toBe("inaccessible");
  });

  it("missing target outside the root is judged by scope first (no existence disclosure)", () => {
    const missing: PathObservation = { kind: "missing", canonicalAncestor: "/other", ancestorIsDirectory: true, ancestorWritable: true, remainder: ["x"], links: [] };
    expect(classifyTarget(missing, "/ws", "read", posix).accessibility).toBe("outside_granted_scope");
  });

  it("missing remainder containing .. is scope-unverified (never inferred)", () => {
    const missing: PathObservation = { kind: "missing", canonicalAncestor: "/ws", ancestorIsDirectory: true, ancestorWritable: true, remainder: ["gone", "..", "..", "etc"], links: [] };
    expect(classifyTarget(missing, "/ws", "create", posix)).toMatchObject({ reason: "scope_unverified", insideWorkspace: false });
  });

  it("denied and every unresolvable reason give the SAME scope-unverified answer (no probing of what lies outside)", () => {
    const answers = [
      classifyTarget({ kind: "denied", links: [] }, "/ws", "read", posix),
      ...(["symlink_loop", "dangling_symlink", "unsupported_link_target", "io_error"] as const).map((reason) =>
        classifyTarget({ kind: "unresolvable", reason, links: [{ at: "/ws/l", target: "/etc" }] }, "/ws", "read", posix),
      ),
    ];
    for (const answer of answers) {
      expect(answer).toEqual({ insideWorkspace: false, symlink: "unknown", accessibility: "outside_granted_scope", reason: "scope_unverified" });
    }
  });
});

describe("decideForTarget", () => {
  const cases = (accessibility: "available" | "invalid" | "inaccessible" | "outside_granted_scope" | "unknown") =>
    classifyTarget(
      accessibility === "available"
        ? dir("/ws/a")
        : accessibility === "outside_granted_scope"
          ? dir("/o")
          : accessibility === "inaccessible"
            ? { kind: "denied", links: [] }
            : accessibility === "unknown"
              ? { kind: "unresolvable", reason: "io_error", links: [] }
              : { kind: "missing", canonicalAncestor: "/ws", ancestorIsDirectory: true, ancestorWritable: true, remainder: ["x"], links: [] },
      "/ws",
      "read",
      posix,
    );

  it("unknown, invalid and inaccessible are blocked for every action, never allow", () => {
    for (const accessibility of ["unknown", "invalid", "inaccessible"] as const) {
      for (const action of ["read", "write", "create", "destructive", "outside_workspace"] as const) {
        expect(decideForTarget(cases(accessibility), action).decision).toBe("blocked");
      }
    }
  });

  it("outside scope needs approval for every action", () => {
    for (const action of ["read", "write", "create", "destructive", "outside_workspace"] as const) {
      expect(decideForTarget(cases("outside_granted_scope"), action)).toMatchObject({ decision: "approval_required", code: "PROJECT_OUTSIDE_SCOPE" });
    }
  });

  it("an unrecognised action is blocked, never allowed (explicit allow-list)", () => {
    const inside = cases("available");
    for (const action of ["", "READ", "delete", "exec", "__proto__"]) {
      expect(decideForTarget(inside, action as never)).toMatchObject({ decision: "blocked", reason: "action_unsupported" });
    }
  });

  it("a scope-unverified target is blocked with the uniform outside_scope answer", () => {
    const unverified = classifyTarget({ kind: "denied", links: [] }, "/ws", "read", posix);
    for (const action of ["read", "write", "create", "destructive", "outside_workspace"] as const) {
      expect(decideForTarget(unverified, action)).toEqual({ decision: "blocked", reason: "outside_scope", code: "PROJECT_OUTSIDE_SCOPE" });
    }
  });

  it("inside: read/write/create allow; destructive and outside_workspace need approval", () => {
    for (const action of ["read", "write", "create"] as const) {
      expect(decideForTarget(cases("available"), action)).toEqual({ decision: "allow", reason: "in_scope", code: null });
    }
    for (const action of ["destructive", "outside_workspace"] as const) {
      expect(decideForTarget(cases("available"), action)).toMatchObject({ decision: "approval_required", code: "PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED" });
    }
  });
});

describe("search helpers", () => {
  it("folds case and Vietnamese diacritics (including đ)", () => {
    expect(foldForSearch("Dự Án Đầu Tiên")).toBe("du an dau tien");
  });

  it("indexes name plus metadata keys and values", () => {
    const text = buildSearchText("Alpha", { owner: "Trần", tags: ["Web", 7], nested: { Env: true } });
    for (const part of ["alpha", "owner", "tran", "web", "7", "env", "true"]) expect(text).toContain(part);
  });

  it("splits a query into folded terms", () => {
    expect(searchTerms("  Dự   ÁN ")).toEqual(["du", "an"]);
    expect(searchTerms("   ")).toEqual([]);
  });

  it("nextUpdatedAt is strictly increasing", () => {
    expect(nextUpdatedAt("2026-12-05T10:00:00.000Z", "2026-12-05T10:00:05.000Z")).toBe("2026-12-05T10:00:05.000Z");
    expect(nextUpdatedAt("2026-12-05T10:00:00.000Z", "2026-12-05T10:00:00.000Z")).toBe("2026-12-05T10:00:00.001Z");
    expect(nextUpdatedAt("2026-12-05T10:00:00.000Z", "2026-12-05T09:00:00.000Z")).toBe("2026-12-05T10:00:00.001Z");
  });
});
