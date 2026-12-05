import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import { AgentForm } from "../../../src/client/features/agents/AgentForm.js";
import { AgentActions, AgentReadOnly, DELETED_TEXT } from "../../../src/client/features/agents/AgentDetail.js";
import { AgentCard, AgentList, buildAgentColumns, EMPTY_LIST_TEXT } from "../../../src/client/features/agents/AgentList.js";
import DataTable from "../../../src/client/ui/DataTable.js";
import { LOADING_TEXT, ListBody } from "../../../src/client/features/agents/AgentsPage.js";
import { CompatibilityVerdict } from "../../../src/client/features/agents/CompatibilityPanel.js";
import { DELETE_CANCEL_LABEL, DELETE_CONFIRM_LABEL, DeleteImpact } from "../../../src/client/features/agents/DeleteDialog.js";
import { NO_SNAPSHOTS_TEXT, SNAPSHOT_COLUMNS, SnapshotCard, SnapshotList } from "../../../src/client/features/agents/SnapshotList.js";
import { EMPTY_FORM } from "../../../src/client/features/agents/agentsView.js";
import type { AgentConfig } from "../../../src/shared/contracts/index.js";
import { showAllColumns } from "./tableTestKit.js";
import { makeAgent, makeSnapshot } from "./agentsTestKit.js";

const html = (node: React.ReactElement): string => renderToString(node).replaceAll("<!-- -->", "");
const noop = (): void => undefined;
const gone = (): AgentConfig =>
  makeAgent({ agentId: "7b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b", name: "Gone", lifecycle: "deleted" });

describe("AgentList", () => {
  it("table layout shows name, role, runtime, model, a text lifecycle tag and accessible row buttons", () => {
    const out = html(
      <DataTable<AgentConfig>
        rows={[makeAgent({ model: "m-1" }), gone()]}
        columns={showAllColumns<AgentConfig>(buildAgentColumns(null, noop))}
        rowKey={(agent) => agent.agentId}
      />,
    );
    for (const column of ["Tên", "Vai trò", "Runtime", "Model", "Vòng đời", "Thao tác"]) expect(out).toContain(column);
    expect(out).toContain("Reviewer");
    expect(out).toContain("runtime-a");
    expect(out).toContain("m-1");
    expect(out).toContain("Đang bật");
    expect(out).toContain("Đã xóa");
    expect(out).toContain("Chưa đặt");
    expect(out).toContain('aria-label="Xem agent Gone"');
    expect(out).toContain('aria-label="Xem và sửa agent Reviewer"');
    expect(out).toContain('aria-pressed="false"');
    expect(out.match(/scope="col"/g)).toHaveLength(6);
    expect(out.match(/scope="row"/g)).toHaveLength(2);
  });

  it("card layout (< md) carries the same facts and the same button label", () => {
    const out = html(<AgentCard agent={makeAgent({ model: "m-1" })} selected={false} onSelect={noop} />);
    expect(out).toContain("Reviewer");
    expect(out).toContain("Đang bật");
    expect(out).toContain("runtime-a");
    expect(out).toContain("m-1");
    expect(out).toContain('aria-label="Xem và sửa agent Reviewer"');
  });

  it("names the set with its count inside a labelled group", () => {
    const out = html(<AgentList agents={[makeAgent(), gone()]} selectedId={null} onSelect={noop} />);
    expect(out).toContain("2 agent, sắp xếp theo tên");
    expect(out).toContain('role="group" aria-label="Danh sách agent"');
  });

  it("shows the empty state in words", () => {
    const out = html(<AgentList agents={[]} selectedId={null} onSelect={noop} />);
    expect(out).toContain(EMPTY_LIST_TEXT);
    expect(out).not.toContain("ant-table");
  });

  it("marks the open agent in text, in both layouts and with aria-pressed", () => {
    const agent = makeAgent();
    expect(html(<AgentList agents={[agent]} selectedId={agent.agentId} onSelect={noop} />)).toBeTruthy();
    expect(html(<AgentCard agent={agent} selected onSelect={noop} />)).toContain("(đang xem)");
    const out = html(
      <DataTable<AgentConfig> rows={[agent]} columns={showAllColumns<AgentConfig>(buildAgentColumns(agent.agentId, noop))} rowKey={(row) => row.agentId} />,
    );
    expect(out).toContain("(đang xem)");
    expect(out).toContain('aria-pressed="true"');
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
    expect(out).toContain("ant-alert-warning");
    expect(out).not.toContain("ant-alert-success");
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
  it("table layout shows read-only immutable snapshots with a text state tag", () => {
    const out = html(
      <DataTable rows={[makeSnapshot()]} columns={showAllColumns(SNAPSHOT_COLUMNS)} rowKey={(snapshot) => snapshot.snapshotId} />,
    );
    expect(out).toContain("Bất biến");
    expect(out).toContain("11111111");
    expect(out).toContain("Frozen instructions");
    expect(out).toContain("Đã xác minh (runtime.capabilities)");
    expect(out).not.toContain("<input");
  });

  it("card layout (< md) carries the same facts", () => {
    const out = html(<SnapshotCard snapshot={makeSnapshot()} />);
    expect(out).toContain("Bất biến");
    expect(out).toContain("Frozen instructions");
    expect(out).toContain("Đã xác minh (runtime.capabilities)");
  });

  it("labels the group as read-only", () => {
    expect(html(<SnapshotList snapshots={[makeSnapshot()]} />)).toContain("chỉ đọc");
  });

  it("explains an empty history", () => {
    expect(html(<SnapshotList snapshots={[]} />)).toContain(NO_SNAPSHOTS_TEXT);
  });
});

describe("DeleteDialog", () => {
  it("states the consequences, including that use by sessions/runs is unchecked, and keeps the safe option wording", () => {
    const out = html(<DeleteImpact agent={makeAgent()} error={null} />);
    expect(out).toContain("xóa mềm");
    expect(out).toContain("Snapshot và lịch sử");
    expect(out).toContain("Chưa kiểm tra được");
    expect(out).toContain("cần bạn xác nhận rõ ràng");
    expect(DELETE_CANCEL_LABEL).toBe("Hủy, giữ lại");
    expect(DELETE_CONFIRM_LABEL).toBe("Xóa agent");
  });

  it("only demands explicit confirmation text for an active agent and shows errors as an alert", () => {
    const draft = html(<DeleteImpact agent={makeAgent({ lifecycle: "draft" })} error="Lỗi X" />);
    expect(draft).not.toContain("cần bạn xác nhận rõ ràng");
    expect(draft).toContain("Lỗi X");
    expect(draft).toContain('role="alert"');
  });
});

describe("AgentForm", () => {
  const props = { projects: [], busy: false, message: null, submitLabel: "Lưu", onChange: noop, onSubmit: noop };

  it("labels every input and links errors with aria-describedby", () => {
    const out = html(
      <AgentForm mode="create" values={EMPTY_FORM} errors={{ name: "Không được để trống.", instructions: "Lỗi chỉ dẫn" }} {...props} />,
    );
    for (const field of ["name", "roleDescription", "instructions", "runtimeId", "model", "outputFormat", "defaultProjectId"]) {
      expect(out).toMatch(new RegExp(`<label[^>]*for="agent-field-${field}"`));
      expect(out).toContain(`id="agent-field-${field}"`);
    }
    expect(out).toContain('aria-describedby="agent-field-name-error"');
    expect(out).toContain('aria-describedby="agent-field-instructions-hint agent-field-instructions-error"');
    expect(out).toContain("ant-form-item-has-error");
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
    expect(out).toMatch(/id="agent-form-message"[^>]*role="alert"|role="alert"[^>]*id="agent-form-message"/);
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
    expect(out).toMatch(/<h1[^>]*>Agents<\/h1>/);
    expect(out).toContain("Tìm theo tên hoặc vai trò");
    expect(out).toContain("Chưa xóa (mặc định)");
    expect(out).toContain("Tạo agent mới");
    expect(out).toContain(LOADING_TEXT);
    expect(out).not.toContain("<style");
  });
});
