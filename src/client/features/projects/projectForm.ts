import {
  PROJECT_ERRORS,
  PROJECT_NAME_MAX_LENGTH,
  PROJECT_METADATA_MAX_BYTES,
  projectNameSchema,
  validateProjectMetadata,
  WORKSPACE_PATH_MAX_LENGTH,
  workspacePathSchema,
  type CreateProjectInput,
  type Project,
  type ProjectMetadata,
  type UpdateProjectInput,
} from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { describeProjectError, FORBIDDEN_LOCATION_TEXT, isConflict } from "./projectModel.js";

/**
 * One key/value line of the metadata editor. Values the editor cannot express as text (numbers,
 * booleans, nested JSON, ...) stay `locked` and are sent back unchanged.
 */
export type MetadataRow = {
  rowId: string;
  key: string;
  value: string;
  locked: boolean;
  raw: unknown;
};

export type FormValues = {
  name: string;
  workspacePath: string;
  rows: readonly MetadataRow[];
};

export type FormField = "name" | "workspacePath" | "metadata";
export type FormErrors = Partial<Record<FormField, string>>;

export const FORM_FIELD_ORDER: readonly FormField[] = ["name", "workspacePath", "metadata"];

export const EMPTY_FORM: FormValues = { name: "", workspacePath: "", rows: [] };

export function newRow(rowId: string): MetadataRow {
  return { rowId, key: "", value: "", locked: false, raw: "" };
}

export function formFromProject(project: Project, nextRowId: () => string): FormValues {
  const rows = Object.entries(project.metadata).map(([key, raw]): MetadataRow => {
    if (typeof raw === "string") return { rowId: nextRowId(), key, value: raw, locked: false, raw };
    return { rowId: nextRowId(), key, value: JSON.stringify(raw), locked: true, raw };
  });
  return { name: project.name, workspacePath: project.workspacePath, rows };
}

export const NAME_REQUIRED_TEXT = "Hãy nhập tên project.";
export const NAME_TOO_LONG_TEXT = `Tên project tối đa ${String(PROJECT_NAME_MAX_LENGTH)} ký tự.`;
export const NAME_CONTROL_TEXT = "Tên project không được chứa ký tự điều khiển.";
export const PATH_REQUIRED_TEXT = "Hãy nhập đường dẫn workspace (đường dẫn tuyệt đối trên máy chạy backend).";
export const PATH_TOO_LONG_TEXT = `Đường dẫn tối đa ${String(WORKSPACE_PATH_MAX_LENGTH)} ký tự.`;
export const PATH_CONTROL_TEXT = "Đường dẫn không được chứa ký tự điều khiển.";
export const METADATA_KEY_MISSING_TEXT = "Có dòng metadata đã nhập giá trị nhưng thiếu khóa.";
export const METADATA_KEY_DUPLICATE_TEXT = "Có khóa metadata bị trùng; mỗi khóa chỉ được dùng một lần.";
export const METADATA_INVALID_TEXT =
  `Metadata không hợp lệ: không dùng các khóa __proto__, constructor, prototype và tổng kích thước tối đa ${String(
    PROJECT_METADATA_MAX_BYTES / 1024,
  )} KiB.`;
export const SERVER_PATH_HINT =
  "Backend không chấp nhận đường dẫn này: cần là đường dẫn tuyệt đối trên máy chạy backend và không phải thư mục gốc của ổ đĩa.";

export type MetadataBuild = { ok: true; metadata: ProjectMetadata } | { ok: false; error: string };

/** Builds the metadata object of the editor. Blank rows are ignored; keys are trimmed. */
export function metadataFromRows(rows: readonly MetadataRow[]): MetadataBuild {
  const metadata: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    if (key === "" && row.value === "" && !row.locked) continue;
    if (key === "") return { ok: false, error: METADATA_KEY_MISSING_TEXT };
    if (seen.has(key)) return { ok: false, error: METADATA_KEY_DUPLICATE_TEXT };
    seen.add(key);
    Object.defineProperty(metadata, key, {
      value: row.locked ? row.raw : row.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (validateProjectMetadata(metadata) !== undefined) return { ok: false, error: METADATA_INVALID_TEXT };
  return { ok: true, metadata };
}

function validateName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const parsed = projectNameSchema.safeParse(raw);
  if (parsed.success) return { ok: true, name: parsed.data };
  const issue = parsed.error.issues[0];
  if (raw.trim() === "") return { ok: false, error: NAME_REQUIRED_TEXT };
  if (issue?.code === "too_big") return { ok: false, error: NAME_TOO_LONG_TEXT };
  return { ok: false, error: NAME_CONTROL_TEXT };
}

function validatePath(raw: string): { ok: true; path: string } | { ok: false; error: string } {
  if (raw.trim() === "") return { ok: false, error: PATH_REQUIRED_TEXT };
  const parsed = workspacePathSchema.safeParse(raw);
  if (parsed.success) return { ok: true, path: parsed.data };
  return { ok: false, error: raw.length > WORKSPACE_PATH_MAX_LENGTH ? PATH_TOO_LONG_TEXT : PATH_CONTROL_TEXT };
}

export type BuildResult<T> = { kind: "ok"; input: T } | { kind: "invalid"; errors: FormErrors } | { kind: "unchanged" };

/**
 * Shape checks only (length, control characters, metadata rules). Whether the path is absolute or
 * a real directory is decided by the backend; the browser never normalizes or interprets paths.
 */
export function buildCreateInput(values: FormValues): BuildResult<CreateProjectInput> {
  const errors: FormErrors = {};
  const name = validateName(values.name);
  if (!name.ok) errors.name = name.error;
  const path = validatePath(values.workspacePath);
  if (!path.ok) errors.workspacePath = path.error;
  const metadata = metadataFromRows(values.rows);
  if (!metadata.ok) errors.metadata = metadata.error;
  if (!name.ok || !path.ok || !metadata.ok) return { kind: "invalid", errors };
  const hasMetadata = Object.keys(metadata.metadata).length > 0;
  return {
    kind: "ok",
    input: {
      name: name.name,
      workspacePath: path.path,
      ...(hasMetadata ? { metadata: metadata.metadata } : {}),
    },
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function sameMetadata(a: ProjectMetadata, b: ProjectMetadata): boolean {
  return stableStringify(a) === stableStringify(b);
}

/** Only changed fields are sent; `expectedUpdatedAt` is the version the edit started from. */
export function buildUpdateInput(project: Project, values: FormValues): BuildResult<UpdateProjectInput> {
  const errors: FormErrors = {};
  const name = validateName(values.name);
  if (!name.ok) errors.name = name.error;
  const path = validatePath(values.workspacePath);
  if (!path.ok) errors.workspacePath = path.error;
  const metadata = metadataFromRows(values.rows);
  if (!metadata.ok) errors.metadata = metadata.error;
  if (!name.ok || !path.ok || !metadata.ok) return { kind: "invalid", errors };

  const changed = {
    ...(name.name !== project.name ? { name: name.name } : {}),
    ...(path.path !== project.workspacePath ? { workspacePath: path.path } : {}),
    ...(sameMetadata(metadata.metadata, project.metadata) ? {} : { metadata: metadata.metadata }),
  };
  if (Object.keys(changed).length === 0) return { kind: "unchanged" };
  return {
    kind: "ok",
    input: { projectId: project.projectId, expectedUpdatedAt: project.updatedAt, ...changed },
  };
}

export type FormFailure = {
  summary: string;
  fields: FormErrors;
  conflict: boolean;
};

/** Maps a failed command to a form-level message, a per-field hint when one is known, and a conflict flag. */
export function describeFormFailure(error: ApiClientError): FormFailure {
  const summary = describeProjectError(error, true);
  const fields: FormErrors =
    error.code === "VALIDATION_FAILED"
      ? { workspacePath: SERVER_PATH_HINT }
      : error.code === PROJECT_ERRORS.PROJECT_WORKSPACE_FORBIDDEN
        ? { workspacePath: FORBIDDEN_LOCATION_TEXT }
        : {};
  return { summary, fields, conflict: isConflict(error) };
}

export function firstInvalidField(errors: FormErrors): FormField | undefined {
  return FORM_FIELD_ORDER.find((field) => errors[field] !== undefined);
}
