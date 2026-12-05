import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import { AgentForm } from "../../../src/client/features/agents/AgentForm.js";
import { AgentActions, AgentReadOnly, DELETED_TEXT } from "../../../src/client/features/agents/AgentDetail.js";
import { AgentList, EMPTY_LIST_TEXT } from "../../../src/client/features/agents/AgentList.js";
import { LOADING_TEXT, ListBody } from "../../../src/client/features/agents/AgentsPage.js";
import { CompatibilityVerdict } from "../../../src/client/features/agents/CompatibilityPanel.js";
import { DeleteDialog } from "../../../src/client/features/agents/DeleteDialog.js";
import { NO_SNAPSHOTS_TEXT, SnapshotList } from "../../../src/client/features/agents/SnapshotList.js";
import { EMPTY_FORM } from "../../../src/client/features/agents/agentsView.js";
import { makeAgent, makeSnapshot } from "./agentsTestKit.js";

const html = (node: React.ReactElement): string => renderToString(node).replaceAll("<!-- -->", "");
const noop = (): void => undefined;

describe("AgentList", () => {
  it("shows name, role, runtime, model and a text lifecycle label with a table caption and scopes", () => {
    const out = html(
      <AgentList
        agents={[makeAgent({ model: "m-1" }), makeAgent({ agentId: "7b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b", name: "Gone", lifecycle: "deleted" })]}
        selectedId={null}
        onSelect={noop}
      />,
    );
    expect(out).toContain("<caption");
    expect(out).toContain('scope="col"');
    expect(out).toContain('scope="row"');
    expect(out).toContain("Reviewer");
    expect(out).toContain("runtime-a");
    expect(out).toContain("m-1");
    expect(out).toContain("Đang bật");
    expect(out).toContain("Đã xóa");
    expect(out).toContain("Chưa đặt");
    expect(out).toContain('aria-label="Xem agent Gone"');
    expect(out).toContain('aria-label="Xem và sửa agent Reviewer"');
  });

  it("shows the empty state in words", () => {
    const out = html(<AgentList agents={[]} selectedId={null} onSelect={noop} />);
    expect(out).toContain(EMPTY_LIST_TEXT);
    expect(out).not.toContain("<table");
  });

  it("marks the open agent in text", () => {
    const agent = makeAgent();
    expect(html(<AgentList agents={[agent]} selectedId={agent.agentId} onSelect={noop} />)).toContain("(đang xem)");
  });
});

describe("ListBody", () => {
  const props = { selectedId: null, onSelect: noop, onRetry: noop };

  it("shows loading text", () => {
    expect(html(<ListBody state={{ status: "loading" }} {...props} />)).toContain(LOADING_TEXT);
  });

  it("shows an error with a retry button", () => {
    const out = html(
      <ListBody state={{ status: "error", error: { kind: "network", message: "Không kết nối được tới backend.", retryable: true } }} {...props} />,
    );
    expect(out).toContain("Không kết nối được tới backend.");
    expect(out).toContain("Thử tải lại");
    expect(out).toContain('role="alert"');
  });

  it("shows launch instructions instead of a vague error when the session is missing", () => {
    const out = html(
      <ListBody state={{ status: "error", error: { kind: "session_required", message: "x", retryable: false } }} {...props} />,
    );
    expect(out).toContain("start.sh/start.bat");
    expect(out).toContain(MISSING_SESSION_TEXT.slice(0, 40));
    expect(out).not.toContain("Thử tải lại");
  });

  it("renders the list when ready", () => {
    expect(html(<ListBody state={{ status: "ready", agents: [makeAgent()] }} {...props} />)).toContain("Reviewer");
  });
});

describe("AgentActions and read-only view", () => {
  const handlers = { busy: false, dirty: false, onEnable: noop, onDisable: noop, onCopy: noop, onDelete: noop };

  it("offers Bật for a draft, Tắt for an active agent, plus Sao chép and Xóa", () => {
    const draft = html(<AgentActions agent={makeAgent({ lifecycle: "draft" })} {...handlers} />);
    expect(draft).toContain(">Bật<");
    expect(draft).not.toContain(">Tắt<");
    const active = html(<AgentActions agent={makeAgent()} {...handlers} />);
    expect(active).toContain(">Tắt<");
    expect(active).not.toContain(">Bật<");
    for (const out of [draft, active]) {
      expect(out).toContain("Sao chép");
      expect(out).toContain("Xóa…");
    }
    expect(html(<AgentActions agent={makeAgent({ lifecycle: "disabled" })} {...handlers} />)).toContain(">Bật<");
  });

  it("offers no action at all for a deleted agent, which is read-only", () => {
    const deleted = makeAgent({ lifecycle: "deleted" });
    expect(html(<AgentActions agent={deleted} {...handlers} />)).toBe("");
    const out = html(<AgentReadOnly agent={deleted} projectLabel="p" />);
    expect(out).toContain("Reviewer");
    expect(out).not.toContain("<input");
    expect(out).not.toContain("<button");
    expect(DELETED_TEXT).toContain("chỉ để xem");
  });

  it("warns that actions ignore unsaved edits", () => {
    expect(html(<AgentActions agent={makeAgent()} {...handlers} dirty />)).toContain("chưa lưu");
  });
});

describe("CompatibilityVerdict", () => {
  const base = { runtimeId: "runtime-a", evidence: [], reason: "Không có bằng chứng" };

  it("renders unknown as 'Chưa xác định' with the missing-evidence wording and never as compatible", () => {
    const out = html(<CompatibilityVerdict result={{ ...base, compatible: "unknown" }} />);
    expect(out).toContain("Chưa xác định");
    expect(out).toContain("Chưa có bằng chứng");
    expect(out).toContain("Không có bằng chứng");
    expect(out.toLowerCase()).not.toContain("tương thích");
    expect(out).toContain("agent-verdict--unknown");
  });

  it("renders compatible and incompatible in words with evidence", () => {
    const evidence = [{ source: "runtime.capabilities", occurredAt: "2026-12-05T09:00:00.000Z", status: "verified" as const }];
    const ok = html(<CompatibilityVerdict result={{ ...base, compatible: "compatible", evidence }} />);
    expect(ok).toContain("<strong>Tương thích</strong>");
    expect(ok).toContain("Đã xác minh: runtime.capabilities");
    const bad = html(<CompatibilityVerdict result={{ ...base, compatible: "incompatible", reason: "thiếu stop" }} />);
    expect(bad).toContain("<strong>Không tương thích</strong>");
    expect(bad).toContain("thiếu stop");
  });
});

describe("SnapshotList", () => {
  it("shows a read-only table of immutable snapshots", () => {
    const out = html(<SnapshotList snapshots={[makeSnapshot()]} />);
    expect(out).toContain("chỉ đọc");
    expect(out).toContain("Bất biến");
    expect(out).toContain("11111111");
    expect(out).toContain("Frozen instructions");
    expect(out).toContain("Đã xác minh (runtime.capabilities)");
    expect(out).not.toContain("<input");
  });

  it("explains an empty history", () => {
    expect(html(<SnapshotList snapshots={[]} />)).toContain(NO_SNAPSHOTS_TEXT);
  });
});

describe("DeleteDialog", () => {
  it("names the agent and states the consequences, including that use by sessions/runs is unchecked", () => {
    const out = html(<DeleteDialog agent={makeAgent()} busy={false} error={null} onConfirm={noop} onCancel={noop} />);
    expect(out).toContain("Xóa agent «Reviewer»?");
    expect(out).toContain("xóa mềm");
    expect(out).toContain("Snapshot và lịch sử");
    expect(out).toContain("Chưa kiểm tra được");
    expect(out).toContain("cần bạn xác nhận rõ ràng");
    expect(out).toContain('aria-labelledby="agent-delete-title"');
    expect(out).toContain("Hủy, giữ lại");
  });

  it("only demands explicit confirmation text for an active agent and shows errors", () => {
    const draft = html(<DeleteDialog agent={makeAgent({ lifecycle: "draft" })} busy={false} error="Lỗi X" onConfirm={noop} onCancel={noop} />);
    expect(draft).not.toContain("cần bạn xác nhận rõ ràng");
    expect(draft).toContain("Lỗi X");
  });
});

describe("AgentForm", () => {
  const props = { projects: [], busy: false, message: null, submitLabel: "Lưu", onChange: noop, onSubmit: noop };

  it("labels every input and links errors with aria-describedby", () => {
    const out = html(
      <AgentForm mode="create" values={EMPTY_FORM} errors={{ name: "Không được để trống.", instructions: "Lỗi chỉ dẫn" }} {...props} />,
    );
    for (const field of ["name", "roleDescription", "instructions", "runtimeId", "model", "outputFormat", "defaultProjectId"]) {
      expect(out).toContain(`for="agent-field-${field}"`);
      expect(out).toContain(`id="agent-field-${field}"`);
    }
    expect(out).toContain('aria-describedby="agent-field-name-error"');
    expect(out).toContain('id="agent-field-name-error"');
    expect(out).toContain("Lỗi: Không được để trống.");
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain("Bản nháp");
    expect(out).toContain("Kích hoạt ngay");
  });

  it("hides the lifecycle choice when editing (lifecycle is not part of update)", () => {
    const out = html(<AgentForm mode="edit" values={EMPTY_FORM} errors={{}} {...props} />);
    expect(out).not.toContain("Kích hoạt ngay");
    expect(out).not.toContain('type="radio"');
  });

  it("announces a form message with the right live role and disables fields while busy", () => {
    const out = html(
      <AgentForm mode="edit" values={EMPTY_FORM} errors={{}} {...props} busy message={{ tone: "error", text: "Hỏng" }} />,
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain("Hỏng");
    expect(out).toContain("disabled");
  });
});

describe("agents route", () => {
  function render(path: string): string {
    return html(
      <StaticRouter location={path}>
        <AppRoutes />
      </StaticRouter>,
    );
  }

  it("renders the real page (not the placeholder) with search, filter and loading text", () => {
    const out = render("/agents");
    expect(out).not.toContain("Chưa triển khai");
    expect(out).toContain("<h1>Agents</h1>");
    expect(out).toContain("Tìm theo tên hoặc vai trò");
    expect(out).toContain("Chưa xóa (mặc định)");
    expect(out).toContain("Tạo agent mới");
    expect(out).toContain(LOADING_TEXT);
    expect(out).not.toContain(" style=");
  });
});
