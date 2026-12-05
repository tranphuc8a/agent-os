import { describe, expect, it } from "vitest";
import { MESSAGES, type ApiClientError } from "../../../src/client/api/client.js";
import {
  ARCHIVE_CONSEQUENCE_TEXT,
  COMMAND_UNKNOWN_OUTCOME_HINT,
  describeAccessibility,
  describeInspectionOutcome,
  describeLifecycle,
  describeProjectError,
  describeReason,
  describeRunReadiness,
  formatDateTime,
  FORBIDDEN_LOCATION_TEXT,
  ARCHIVED_GRANT_REVOKED_TEXT,
  CONFIRM_PATH_CONSEQUENCE_TEXT,
  isConflict,
  pathChangeCandidate,
  isNotFound,
  toStatusTone,
} from "../../../src/client/features/projects/projectModel.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import {
  workspaceAccessibilitySchema,
  workspaceReasonSchema,
  projectLifecycleSchema,
} from "../../../src/shared/contracts/index.js";
import { makeInspection, makeProject } from "./projectsTestKit.js";

const error = (partial: Partial<ApiClientError>): ApiClientError => ({
  kind: "api_error",
  message: MESSAGES.api_error,
  retryable: false,
  ...partial,
});

describe("accessibility and lifecycle labels (UI-004)", () => {
  it("gives every workspace state a distinct text label and a distinct glyph", () => {
    const views = workspaceAccessibilitySchema.options.map((value) => describeAccessibility(value));
    expect(new Set(views.map((view) => view.label)).size).toBe(views.length);
    expect(new Set(views.map((view) => view.icon)).size).toBe(views.length);
    expect(describeAccessibility("available").label).toBe("Khả dụng");
    expect(describeAccessibility("invalid").label).toBe("Không hợp lệ");
    expect(describeAccessibility("inaccessible").label).toBe("Không truy cập được");
    expect(describeAccessibility("outside_granted_scope").label).toBe("Ngoài phạm vi được cấp");
    expect(describeAccessibility("unknown").label).toBe("Chưa xác định");
  });

  it("labels every lifecycle in Vietnamese with distinct glyphs", () => {
    const views = projectLifecycleSchema.options.map((value) => describeLifecycle(value));
    expect(views.map((view) => view.label)).toEqual(["Bản nháp", "Đang hoạt động", "Đã lưu trữ"]);
    expect(new Set(views.map((view) => view.icon)).size).toBe(3);
  });

  it("maps view-model tones to StatusTag tones, with unknown/archived never shown as success", () => {
    expect(toStatusTone("ok")).toBe("success");
    expect(toStatusTone("bad")).toBe("error");
    expect(toStatusTone("wait")).toBe("neutral");
    expect(toStatusTone("warn")).toBe("warning");
    expect(toStatusTone(describeAccessibility("unknown").tone)).not.toBe("success");
    expect(toStatusTone(describeLifecycle("archived").tone)).not.toBe("success");
  });

  it("describes every inspection reason", () => {
    for (const reason of workspaceReasonSchema.options) expect(describeReason(reason).length).toBeGreaterThan(10);
  });
});

describe("describeRunReadiness", () => {
  it("is ready only for an active project with an available workspace", () => {
    expect(describeRunReadiness({ lifecycle: "active", accessibility: "available" }).ready).toBe(true);
    for (const accessibility of ["invalid", "inaccessible", "outside_granted_scope", "unknown"] as const) {
      expect(describeRunReadiness({ lifecycle: "active", accessibility }).ready, accessibility).toBe(false);
    }
  });

  it("explains in words why a draft project cannot run agents", () => {
    const view = describeRunReadiness({ lifecycle: "draft", accessibility: "invalid" });
    expect(view.ready).toBe(false);
    expect(view.headline).toContain("bản nháp");
    expect(view.detail).toContain("Kiểm tra lại workspace");
  });

  it("names the cause for invalid and inaccessible workspaces", () => {
    expect(describeRunReadiness({ lifecycle: "active", accessibility: "invalid" }).headline).toContain("không hợp lệ");
    expect(describeRunReadiness({ lifecycle: "active", accessibility: "inaccessible" }).headline).toContain(
      "không truy cập được",
    );
    expect(describeRunReadiness({ lifecycle: "active", accessibility: "outside_granted_scope" }).detail).toContain(
      "phạm vi",
    );
  });

  it("an archived project is read-only whatever its workspace says", () => {
    const view = describeRunReadiness({ lifecycle: "archived", accessibility: "available" });
    expect(view.ready).toBe(false);
    expect(view.detail).toContain("vẫn được giữ");
  });
});

describe("describeInspectionOutcome", () => {
  it("reports success for an available workspace", () => {
    const view = describeInspectionOutcome(makeProject(), makeInspection(), "created");
    expect(view.tone).toBe("ok");
    expect(view.text).toContain("Đã tạo project “Cổng thông tin”");
    expect(view.text).toContain("Workspace khả dụng");
  });

  it("explains that a draft project was still saved when the workspace failed", () => {
    const inspection = makeInspection({ code: "PROJECT_WORKSPACE_INVALID", reason: "missing" }, "invalid");
    const view = describeInspectionOutcome(
      makeProject({ lifecycle: "draft", accessibility: "invalid" }),
      inspection,
      "created",
    );
    expect(view.tone).toBe("warn");
    expect(view.text).toContain("Thư mục workspace không tồn tại");
    expect(view.text).toContain("lưu ở bản nháp");
  });

  it("uses the right verb for revalidation and update", () => {
    const inspection = makeInspection({ reason: "permission_denied" }, "inaccessible");
    const project = makeProject({ accessibility: "inaccessible" });
    expect(describeInspectionOutcome(project, inspection, "validated").text).toContain("Đã kiểm tra lại workspace");
    expect(describeInspectionOutcome(project, inspection, "updated").text).toContain("Đã lưu thay đổi");
  });
});

describe("describeProjectError", () => {
  it("shows the session guidance for a missing session", () => {
    expect(describeProjectError(error({ kind: "session_required", code: "SESSION_REQUIRED" }))).toBe(MISSING_SESSION_TEXT);
  });

  it("maps stable codes to fixed Vietnamese text and never echoes server text", () => {
    const conflict = describeProjectError(error({ code: "PROJECT_CONFLICT" }), true);
    expect(conflict).toContain("Hãy tải lại");
    expect(describeProjectError(error({ code: "PROJECT_ARCHIVED" }))).toContain("chỉ đọc");
    expect(describeProjectError(error({ code: "PROJECT_NOT_FOUND", kind: "not_found" }))).toContain("Không tìm thấy");
    expect(describeProjectError(error({ code: "VALIDATION_FAILED" }))).toContain("từ chối dữ liệu nhập");
  });

  it("falls back to the fixed client message plus the code, with an unknown-outcome hint for network commands", () => {
    expect(describeProjectError(error({ code: "SOMETHING_ELSE" }))).toBe(`${MESSAGES.api_error} (mã lỗi SOMETHING_ELSE)`);
    const network = error({ kind: "network", message: MESSAGES.network, retryable: true });
    expect(describeProjectError(network, true)).toContain(COMMAND_UNKNOWN_OUTCOME_HINT);
    expect(describeProjectError(network, false)).not.toContain(COMMAND_UNKNOWN_OUTCOME_HINT);
  });

  it("recognizes conflict and not-found errors", () => {
    expect(isConflict(error({ code: "PROJECT_CONFLICT" }))).toBe(true);
    expect(isNotFound(error({ code: "PROJECT_NOT_FOUND" }))).toBe(true);
    expect(isNotFound(error({ kind: "not_found" }))).toBe(true);
    expect(isNotFound(error({ code: "X" }))).toBe(false);
  });
});

describe("new server outcomes (security hardening)", () => {
  it("shows a fixed Vietnamese message for PROJECT_WORKSPACE_FORBIDDEN and the forbidden_location reason", () => {
    expect(describeProjectError(error({ code: "PROJECT_WORKSPACE_FORBIDDEN" }), true)).toBe(FORBIDDEN_LOCATION_TEXT);
    expect(FORBIDDEN_LOCATION_TEXT).toContain("thư mục home");
    expect(describeReason("forbidden_location")).toContain("bị cấm");
  });

  it("explains that a changed path target does not get its grant back automatically", () => {
    expect(describeReason("path_changed")).toContain("không tự áp dụng");
    expect(describeProjectError(error({ code: "PROJECT_PATH_CHANGED" }))).toContain("không tự cấp lại");
    const readiness = describeRunReadiness({ lifecycle: "active", accessibility: "outside_granted_scope" });
    expect(readiness.detail).toContain("không tự cấp lại");
    expect(readiness.detail).toContain("Kiểm tra lại workspace");
    const inspection = makeInspection(
      { code: "PROJECT_PATH_CHANGED", reason: "path_changed", check: { ...makeInspection().check, canonicalPath: "/real/dir", accessibility: "outside_granted_scope" } },
      "outside_granted_scope",
    );
    const view = describeInspectionOutcome(makeProject({ accessibility: "outside_granted_scope" }), inspection, "validated");
    expect(view.tone).toBe("warn");
    expect(view.text).toContain("xác nhận lại đường dẫn mới");
  });

  it("offers a canonical path to confirm only after a path_changed inspection that reports one", () => {
    const base = makeInspection();
    const changed = { ...base, reason: "path_changed" as const, check: { ...base.check, canonicalPath: "/real/dir" } };
    expect(pathChangeCandidate(changed)).toBe("/real/dir");
    expect(pathChangeCandidate({ ...base })).toBeUndefined();
    const withoutPath = { ...changed, check: { ...changed.check, canonicalPath: undefined } };
    expect(pathChangeCandidate(withoutPath)).toBeUndefined();
  });

  it("states the consequences of confirming a new path and of archiving (grant revoked)", () => {
    expect(CONFIRM_PATH_CONSEQUENCE_TEXT).toContain("thu hồi quyền truy cập workspace hiện tại");
    expect(ARCHIVE_CONSEQUENCE_TEXT).toContain("THU HỒI");
    expect(ARCHIVED_GRANT_REVOKED_TEXT).toContain("thu hồi");
  });
});

describe("misc text", () => {
  it("states that archiving keeps tasks, sessions and runs", () => {
    expect(ARCHIVE_CONSEQUENCE_TEXT).toContain("KHÔNG bị xóa");
    expect(ARCHIVE_CONSEQUENCE_TEXT).toContain("run");
  });

  it("formats valid dates in vi-VN and leaves an unparsable value as is", () => {
    const iso = "2026-12-05T08:09:10.000Z";
    expect(formatDateTime(iso)).toBe(new Date(iso).toLocaleString("vi-VN", { hour12: false }));
    expect(formatDateTime("not a date")).toBe("not a date");
  });
});
