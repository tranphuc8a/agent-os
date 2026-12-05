import type { TableProps } from "antd";
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TASK_ERROR_CODES, TASK_LIFECYCLES } from "../../../src/shared/contracts/index.js";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import { ACCEPTANCE_EXPLANATION, TASK_ERROR_MESSAGES } from "../../../src/client/features/tasks/tasksApi.js";
import { ConfirmDialog, ConfirmDialogBody } from "../../../src/client/features/tasks/ConfirmDialog.js";
import {
  CLAIM_NOTICE,
  CriteriaPanel,
  EvidenceForm,
  EvidenceList,
  NO_CRITERIA_TEXT,
  NO_EVIDENCE_TEXT,
} from "../../../src/client/features/tasks/CriteriaPanel.js";
import { DependencyItems, DependencyPanel, NO_PREREQUISITES_TEXT } from "../../../src/client/features/tasks/DependencyPanel.js";
import { DependencyMap, NO_DEPENDENCIES_TEXT } from "../../../src/client/features/tasks/DependencyMap.js";
import { HISTORY_COLUMNS, HistoryCard, HistoryList, NO_HISTORY_TEXT } from "../../../src/client/features/tasks/HistoryList.js";
import { TaskDetail, TaskSummary, DETAIL_LOADING_TEXT } from "../../../src/client/features/tasks/TaskDetail.js";
import { PRIORITY_OPTIONS, TaskForm } from "../../../src/client/features/tasks/TaskForm.js";
import { EMPTY_LIST_TEXT, TaskList, TaskRowCard, taskColumns, type TaskRowContext } from "../../../src/client/features/tasks/TaskList.js";
import { LOADING_TEXT, ListBody, ProjectPicker } from "../../../src/client/features/tasks/TasksPage.js";
import {
  RESERVED_TEXT,
  StatusActions,
  StatusPanel,
  TERMINAL_TEXT,
} from "../../../src/client/features/tasks/StatusPanel.js";
import { createTasksApi } from "../../../src/client/features/tasks/tasksApi.js";
import {
  agentIndex,
  agentOptions,
  CYCLE_NOTE,
  dependencyCandidates,
  dependencyFailureText,
  EMPTY_FORM,
  GRAPH_UNAVAILABLE_TEXT,
  projectChoices,
  titleLookup,
  USER_CLAIM_LABEL,
} from "../../../src/client/features/tasks/tasksView.js";
import { createApiClient } from "../../../src/client/api/client.js";
import { makeAgent } from "./agentsTestKit.js";
import {
  AGENT_CONTRIBUTOR,
  AGENT_GONE,
  AGENT_OWNER,
  AGENT_REVIEWER,
  claim,
  makeCriterion,
  makeDependency,
  makeDetail,
  makeRecord,
  makeTask,
  PROJECT_ID,
  TASK_A,
  TASK_B,
} from "./tasksTestKit.js";

const html = (node: React.ReactElement): string => renderToString(node).replaceAll("<!-- -->", "");
const noop = (): void => undefined;

type Columns<T> = NonNullable<TableProps<T>["columns"]>;

/** The table layout (>= md) is lazy, so its cells are rendered straight from the column definitions. */
function cellsOf<T>(columns: Columns<T>, record: T): string {
  return columns
    .map((column, index) => {
      const render = "render" in column ? column.render : undefined;
      return html(<>{render?.(undefined, record, index) as React.ReactNode}</>);
    })
    .join(" | ");
}
const api = createTasksApi(createApiClient());

describe("TaskList", () => {
  const agents = agentIndex([
    makeAgent({ agentId: AGENT_OWNER, name: "Chủ nhiệm" }),
    makeAgent({ agentId: AGENT_CONTRIBUTOR, name: "Cộng tác viên" }),
    makeAgent({ agentId: AGENT_REVIEWER, name: "Người duyệt" }),
  ]);
  const context = (overrides: Partial<TaskRowContext> = {}): TaskRowContext => ({
    criteria: [],
    dependencies: [],
    agents,
    selectedId: null,
    onSelect: noop,
    ...overrides,
  });
  const props = { ...context(), limit: 500 };
  /** Both layouts carry the same facts: the narrow card and the table cells. */
  const layouts = (task: ReturnType<typeof makeTask>, overrides: Partial<TaskRowContext> = {}): string[] => {
    const ctx = context(overrides);
    return [html(<TaskRowCard task={task} context={ctx} />), cellsOf(taskColumns(ctx), task)];
  };

  it("shows a text label for every status, in both layouts, with an accessible name for the list", () => {
    const tasks = TASK_LIFECYCLES.map((lifecycle, index) =>
      makeTask({ taskId: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${String(index)}`, title: `Task ${lifecycle}`, lifecycle }),
    );
    for (const [index, label] of ["Chờ xử lý", "Bị chặn", "Đang chạy", "Đang chờ", "Thất bại", "Hoàn tất", "Đã hủy"].entries()) {
      const task = tasks[index];
      if (task === undefined) throw new Error("missing task");
      for (const out of layouts(task)) expect(out).toContain(`<span>${label}</span>`);
    }
    const [card, cells] = layouts(makeTask({ title: "Task pending" }));
    expect(card).toContain("Xem chi tiết task Task pending");
    expect(cells).toContain("Xem chi tiết task Task pending");
    const list = html(<TaskList tasks={tasks} {...props} />);
    expect(list).toContain('role="group"');
    expect(list).toContain('aria-label="7 task của project, sắp xếp theo thứ tự backend trả về"');
  });

  it("has the table columns in the agreed order, secondary ones only from lg", () => {
    const columns = taskColumns(context());
    expect(columns.map((column) => column.title)).toEqual([
      "Tiêu đề",
      "Trạng thái",
      "Ưu tiên",
      "Người phụ trách",
      "Tiêu chí nghiệm thu",
      "Phụ thuộc",
      "Thao tác",
    ]);
    expect(columns.filter((column) => column.responsive !== undefined).map((column) => column.title)).toEqual([
      "Người phụ trách",
      "Tiêu chí nghiệm thu",
      "Phụ thuộc",
    ]);
  });

  it("shows owner, contributor and reviewer on separate lines and an id for a vanished agent", () => {
    const task = makeTask({
      ownerAgentId: AGENT_OWNER,
      contributorAgentIds: [AGENT_CONTRIBUTOR],
      reviewerAgentIds: [AGENT_REVIEWER, AGENT_GONE],
    });
    for (const out of layouts(task)) {
      expect(out).toContain("Owner:</span> <span>Chủ nhiệm</span>");
      expect(out).toContain("Contributor:</span> <span>Cộng tác viên</span>");
      expect(out).toContain("Reviewer:</span> <span>Người duyệt</span>");
      expect(out).toContain(AGENT_GONE);
      expect(out.indexOf("Owner:")).toBeLessThan(out.indexOf("Contributor:"));
      expect(out.indexOf("Contributor:")).toBeLessThan(out.indexOf("Reviewer:"));
    }
  });

  it("shows verified/total criteria, dependency state with a Vietnamese reason and the dispatch flag in words", () => {
    const overrides = {
      criteria: [makeCriterion({ lifecycle: "verified" }), makeCriterion({ acceptanceCriterionId: "e0000000-0000-4000-8000-000000000009" })],
      dependencies: [makeDependency({ lifecycle: "failed", predecessorLifecycle: "failed" })],
    };
    for (const out of layouts(makeTask({ dispatchEligible: false, lifecycle: "blocked" }), overrides)) {
      expect(out).toContain("1/2 tiêu chí đã xác minh");
      expect(out).toContain("0/1 tiên quyết đã thỏa mãn");
      expect(out).toContain("Tiên quyết thất bại");
      expect(out).toContain("«Thu thập dữ liệu» đã thất bại");
      expect(out).not.toContain("RAW SERVER");
      expect(out).toContain("Chưa đủ điều kiện điều phối");
    }
    for (const out of layouts(makeTask())) expect(out).toContain("Đủ điều kiện điều phối");
  });

  it("shows the empty state in words and marks the open task and the truncation", () => {
    expect(html(<TaskList tasks={[]} {...props} />)).toContain(EMPTY_LIST_TEXT);
    for (const out of layouts(makeTask(), { selectedId: TASK_A })) {
      expect(out).toContain("(đang xem)");
      expect(out).toContain('aria-pressed="true"');
    }
    const open = html(<TaskList tasks={[makeTask()]} {...props} selectedId={TASK_A} limit={1} />);
    expect(open).toContain("có thể còn task chưa hiện");
    expect(html(<TaskList tasks={[makeTask()]} {...props} />)).not.toContain("có thể còn task chưa hiện");
  });
});

describe("ListBody", () => {
  const props = { agents: [], selectedId: null, limit: 500, onSelect: noop, onRetry: noop };

  it("shows loading, error with retry, and the session instructions", () => {
    expect(html(<ListBody state={{ phase: "loading", data: null, error: null }} {...props} />)).toContain(LOADING_TEXT);
    const failed = html(
      <ListBody state={{ phase: "error", data: null, error: { kind: "network", message: "Không kết nối được tới backend.", retryable: true } }} {...props} />,
    );
    expect(failed).toContain("Không kết nối được tới backend.");
    expect(failed).toContain("Thử tải lại");
    expect(failed).toContain('role="alert"');
    const noSession = html(
      <ListBody state={{ phase: "error", data: null, error: { kind: "session_required", message: "x", retryable: false } }} {...props} />,
    );
    expect(noSession).toContain("start.sh/start.bat");
    expect(noSession).toContain(MISSING_SESSION_TEXT.slice(0, 40));
    expect(noSession).not.toContain("Thử tải lại");
  });

  it("keeps stale data visible with a warning when a refresh fails", () => {
    const out = html(
      <ListBody
        state={{
          phase: "error",
          data: { tasks: [makeTask()], acceptanceCriteria: [], dependencies: [] },
          error: { kind: "network", message: "Không kết nối được tới backend.", retryable: true },
        }}
        {...props}
      />,
    );
    expect(out).toContain("1 task của project");
    expect(out).toContain("có thể đã cũ");
  });
});

describe("ProjectPicker", () => {
  it("lists projects and labels archived ones in words", () => {
    const out = html(
      <ProjectPicker
        choices={[
          { projectId: PROJECT_ID, label: "Cổng", archived: false },
          { projectId: "2", label: "Cũ (đã lưu trữ, chỉ xem)", archived: true },
        ]}
        value={PROJECT_ID}
        onChange={noop}
      />,
    );
    expect(out).toContain('for="task-project-picker"');
    expect(out).toContain('id="task-project-picker"');
    expect(out).toContain("Cổng");
    expect(projectChoices([{ projectId: "2", name: "Cũ", lifecycle: "archived" }])[0]?.label).toContain("đã lưu trữ");
  });
});

describe("StatusActions", () => {
  it("offers only browser-valid targets and never failed or blocked buttons", () => {
    for (const lifecycle of ["pending", "blocked", "running", "waiting"] as const) {
      const out = html(<StatusActions task={makeTask({ lifecycle })} busy={false} onRequest={noop} />);
      expect(out).not.toContain('id="task-status-failed"');
      expect(out).not.toContain('id="task-status-blocked"');
      expect(out).toContain(RESERVED_TEXT);
    }
    const running = html(<StatusActions task={makeTask({ lifecycle: "running" })} busy={false} onRequest={noop} />);
    expect(running).toContain('id="task-status-completed"');
    expect(running).toContain("Hoàn tất…");
    expect(running).toContain("người dùng không tự đánh dấu được");
    const pending = html(<StatusActions task={makeTask({ lifecycle: "pending" })} busy={false} onRequest={noop} />);
    expect(pending).not.toContain('id="task-status-completed"');
    expect(pending).toContain("Hủy task…");
  });

  it("makes terminal tasks read-only: no buttons, no reason field", () => {
    for (const lifecycle of ["completed", "failed", "cancelled"] as const) {
      const actions = html(<StatusActions task={makeTask({ lifecycle })} busy={false} onRequest={noop} />);
      expect(actions).toContain(TERMINAL_TEXT);
      expect(actions).not.toContain("<button");
      const panel = html(<StatusPanel api={api} task={makeTask({ lifecycle })} onDetail={noop} onReload={noop} />);
      expect(panel).not.toContain("<button");
      expect(panel).not.toContain("<input");
    }
  });

  it("labels the reason field and lists the current status in words", () => {
    const out = html(<StatusPanel api={api} task={makeTask({ lifecycle: "running" })} onDetail={noop} onReload={noop} />);
    expect(out).toContain('for="task-status-reason"');
    expect(out).toContain("Đang chạy");
    expect(out).toContain('id="task-status-message"');
  });
});

describe("completion refusal text", () => {
  it("states that verified, system-recorded evidence is required and that users cannot tick it off", () => {
    for (const code of [TASK_ERROR_CODES.acceptanceMissing, TASK_ERROR_CODES.acceptanceUnavailable]) {
      const text = TASK_ERROR_MESSAGES[code] ?? "";
      expect(text).toContain(ACCEPTANCE_EXPLANATION);
      expect(text).toContain("cần bằng chứng đã xác minh do hệ thống ghi nhận; người dùng không tự đánh dấu được");
    }
  });

  it("never renders a fake 'mark as done' control for criteria", () => {
    const out = html(
      <CriteriaPanel api={api} detail={makeDetail({ task: makeTask({ lifecycle: "running" }) })} onDetail={noop} />,
    );
    expect(out.toLowerCase()).not.toContain("đánh dấu đã xong");
    expect(out.toLowerCase()).not.toContain("đánh dấu hoàn thành");
    expect(out).not.toContain('type="checkbox"');
  });
});

describe("ConfirmDialog", () => {
  it("names the consequence lines and the last error, with an alert for the error", () => {
    const out = html(<ConfirmDialogBody lines={["Không hoàn tác được.", "Dòng hai."]} error="Lỗi Y" />);
    expect(out).toContain("Không hoàn tác được.");
    expect(out).toContain("Dòng hai.");
    expect(out).toContain('id="task-confirm-body"');
    expect(out).toContain('role="alert"');
    expect(out).toContain("Lỗi Y");
    expect(html(<ConfirmDialogBody lines={["A"]} error={null} />)).not.toContain('role="alert"');
  });

  it("renders without throwing on the server (the modal itself only mounts in a browser)", () => {
    expect(() =>
      html(
        <ConfirmDialog
          title="Hủy task «X»?"
          lines={["Không hoàn tác được."]}
          confirmLabel="Hủy task"
          busyLabel="Đang gửi…"
          cancelLabel="Quay lại"
          busy={false}
          destructive
          error={null}
          onConfirm={noop}
          onCancel={noop}
        />,
      ),
    ).not.toThrow();
  });
});

describe("criteria and evidence", () => {
  it("renders a browser claim as 'Người dùng tuyên bố — chưa xác minh', even if it claims verified", () => {
    const out = html(<EvidenceList evidence={[claim({ status: "verified" }), claim({ eventId: "ref-9" })]} />);
    expect(out.split(USER_CLAIM_LABEL)).toHaveLength(3);
    expect(out).toContain("ref-9");
    expect(out).not.toContain(">Đã xác minh<");
  });

  it("renders owner evidence as verified and an empty list in words", () => {
    const out = html(<EvidenceList evidence={[{ source: "run.verifier", occurredAt: "2026-12-05T08:00:00.000Z", status: "verified" }]} />);
    expect(out).toContain("Đã xác minh");
    expect(out).toContain("run.verifier");
    expect(html(<EvidenceList evidence={[]} />)).toContain(NO_EVIDENCE_TEXT);
  });

  it("shows each criterion with required flag, text status and the claim form, plus the notice", () => {
    const detail = makeDetail({
      task: makeTask({ lifecycle: "running" }),
      acceptanceCriteria: [
        makeCriterion({ evidence: [claim()] }),
        makeCriterion({ acceptanceCriterionId: "e0000000-0000-4000-8000-000000000002", required: false, lifecycle: "verified", description: "Đã kiểm" }),
      ],
    });
    const out = html(<CriteriaPanel api={api} detail={detail} onDetail={noop} />);
    expect(out).toContain("Bắt buộc");
    expect(out).toContain("Không bắt buộc");
    expect(out).toContain("Chưa xác minh");
    expect(out).toContain(CLAIM_NOTICE);
    expect(out).toContain("1/2 tiêu chí đã xác minh");
    expect(out).toContain(USER_CLAIM_LABEL);
    expect(out.split("task-evidence-form")).toHaveLength(2);
  });

  it("offers no claim form once the task is terminal or the criterion is final", () => {
    const terminal = html(
      <CriteriaPanel api={api} detail={makeDetail({ task: makeTask({ lifecycle: "completed" }) })} onDetail={noop} />,
    );
    expect(terminal).not.toContain("task-evidence-form");
    expect(html(<CriteriaPanel api={api} detail={makeDetail({ acceptanceCriteria: [] })} onDetail={noop} />)).toContain(NO_CRITERIA_TEXT);
  });

  it("labels the claim button as an unverified claim and the field as optional", () => {
    const detail = makeDetail();
    const criterion = makeCriterion();
    const out = html(<EvidenceForm api={api} detail={detail} criterion={criterion} onDetail={noop} />);
    expect(out).toContain(`for="task-evidence-ref-${criterion.acceptanceCriterionId}"`);
    expect(out).toContain("Ghi nhận tuyên bố");
    expect(out).toContain("chưa xác minh");
    expect(out).not.toContain("Đã xác minh");
  });
});

describe("dependencies", () => {
  const prerequisite = makeDependency();
  const titleOf = titleLookup([makeTask(), makeTask({ taskId: TASK_B, title: "Thu thập dữ liệu" })]);

  it("lists prerequisites with task status, dependency state and a Vietnamese reason", () => {
    const out = html(
      <DependencyItems title="Tiên quyết" empty={NO_PREREQUISITES_TEXT} items={[prerequisite]} side="predecessor" titleOf={titleOf} onOpen={noop} />,
    );
    expect(out).toContain("Thu thập dữ liệu");
    expect(out).toContain("Đang chạy");
    expect(out).toContain("Chưa thỏa mãn");
    expect(out).toContain("chưa hoàn tất");
    expect(out).not.toContain("RAW SERVER");
  });

  it("explains an empty list", () => {
    expect(
      html(<DependencyItems title="T" empty={NO_PREREQUISITES_TEXT} items={[]} side="predecessor" titleOf={titleOf} onOpen={noop} />),
    ).toContain(NO_PREREQUISITES_TEXT);
  });

  it("excludes the task itself and existing prerequisites from the predecessor choices", () => {
    const other = makeTask({ taskId: TASK_B, title: "Hạng mục B" });
    const third = makeTask({ taskId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", title: "Hạng mục C" });
    const candidates = dependencyCandidates([makeTask(), other, third], TASK_A, [prerequisite]);
    expect(candidates.map((candidate) => candidate.title)).toEqual(["Hạng mục C"]);
    const out = html(
      <DependencyPanel
        api={api}
        detail={makeDetail({ prerequisites: [prerequisite] })}
        projectTasks={[makeTask(), other, third]}
        projectDependencies={[prerequisite]}
        graphLoaded
        onDetail={noop}
        onOpen={noop}
      />,
    );
    expect(out).toContain('for="task-dep-predecessor"');
    expect(out).toContain('id="task-dep-predecessor"');
    expect(out).toContain('id="task-dep-message"');
  });

  it("gives terminal tasks no form to add a prerequisite", () => {
    const done = html(
      <DependencyPanel
        api={api}
        detail={makeDetail({ task: makeTask({ lifecycle: "cancelled" }) })}
        projectTasks={[makeTask(), makeTask({ taskId: TASK_B, title: "Hạng mục B" })]}
        projectDependencies={[]}
        graphLoaded
        onDetail={noop}
        onOpen={noop}
      />,
    );
    expect(done).not.toContain("task-dep-predecessor");
  });

  it("builds the cycle path text A -> B -> A from the loaded graph, with the direction note", () => {
    const edges = [{ predecessorTaskId: TASK_A, successorTaskId: TASK_B }];
    const titles = titleLookup([makeTask({ taskId: TASK_A, title: "A" }), makeTask({ taskId: TASK_B, title: "B" })]);
    // The user adds "B must finish before A" on task A while "A before B" already exists.
    const text = dependencyFailureText(
      { code: TASK_ERROR_CODES.dependencyCycle, message: TASK_ERROR_MESSAGES[TASK_ERROR_CODES.dependencyCycle] ?? "", kind: "api_error" },
      { edges, graphLoaded: true, predecessorId: TASK_B, successorId: TASK_A, titleOf: titles },
    );
    expect(text).toContain("Chu trình: «B» → «A» → «B»");
    expect(text).toContain(CYCLE_NOTE);
    expect(text).toContain("chu trình");
  });

  it("says so when the graph is unavailable, and keeps other codes on their fixed text", () => {
    const base = { edges: [], predecessorId: TASK_B, successorId: TASK_A, titleOf: titleOf };
    const cycle = dependencyFailureText({ code: TASK_ERROR_CODES.dependencyCycle, message: "M", kind: "api_error" }, { ...base, graphLoaded: false });
    expect(cycle).toContain(GRAPH_UNAVAILABLE_TEXT);
    const exists = dependencyFailureText({ code: TASK_ERROR_CODES.dependencyExists, message: "Đã tồn tại", kind: "api_error" }, { ...base, graphLoaded: true });
    expect(exists).toBe("Đã tồn tại");
    const network = dependencyFailureText({ message: "Mất mạng", kind: "network" }, { ...base, graphLoaded: true });
    expect(network).toContain("Kết quả chưa xác định");
  });

  it("renders the dependency map as nested lists with text states and an empty state", () => {
    const tasks = [makeTask({ taskId: TASK_B, title: "Nền tảng", lifecycle: "completed" }), makeTask({ title: "Giao diện", lifecycle: "blocked" })];
    const out = html(
      <DependencyMap tasks={tasks} dependencies={[makeDependency({ predecessorTaskId: TASK_B, successorTaskId: TASK_A })]} onOpen={noop} />,
    );
    expect(out).toContain("Nền tảng");
    expect(out).toContain("Giao diện");
    expect(out).toContain("Hoàn tất");
    expect(out).toContain("Bị chặn");
    expect(out).toContain("chờ ·");
    expect(out.match(/<ul/g)?.length).toBe(2);
    expect(html(<DependencyMap tasks={tasks} dependencies={[]} onOpen={noop} />)).toContain(NO_DEPENDENCIES_TEXT);
  });
});

describe("HistoryList", () => {
  const records = [
    makeRecord(),
    makeRecord({ historyId: "90000000-0000-4000-8000-000000000002", from: "pending", to: "blocked", source: "dependency", relatedTaskId: TASK_B, reason: "Chờ nền tảng" }),
  ];

  it("shows when, from/to in words, source, reason and related ids in the narrow card", () => {
    const out = records.map((record) => html(<HistoryCard record={record} />)).join(" ");
    expect(out).toContain("Tạo mới");
    expect(out).toContain("<span>Chờ xử lý</span>");
    expect(out).toContain("<span>Bị chặn</span>");
    expect(out).toContain("Đánh giá phụ thuộc");
    expect(out).toContain("Chờ nền tảng");
    expect(out).toContain("task tiên quyết bbbbbbbb");
    expect(out).toContain("Không ghi lý do");
    expect(out).toContain("đến");
  });

  it("has the same facts in the table columns and an accessible name for the data set", () => {
    expect(HISTORY_COLUMNS.map((column) => column.title)).toEqual(["Thời điểm", "Chuyển", "Nguồn", "Lý do", "Liên quan"]);
    const out = records.map((record) => cellsOf(HISTORY_COLUMNS, record)).join(" ");
    expect(out).toContain("Tạo mới");
    expect(out).toContain("Đánh giá phụ thuộc");
    expect(out).toContain("Chờ nền tảng");
    expect(out).toContain("task tiên quyết bbbbbbbb");
    const list = html(<HistoryList history={records} />);
    expect(list).toContain('aria-label="Lịch sử chuyển trạng thái, cũ nhất trước"');
    expect(html(<HistoryList history={[]} />)).toContain(NO_HISTORY_TEXT);
  });
});

describe("TaskSummary and TaskDetail", () => {
  it("shows roles separately, the description and the dispatch flag", () => {
    const task = makeTask({ description: "Nội dung\nnhiều dòng", ownerAgentId: AGENT_OWNER, dispatchEligible: false });
    const out = html(<TaskSummary task={task} agents={[makeAgent({ agentId: AGENT_OWNER, name: "Chủ" })]} />);
    expect(out).toContain("Owner:</span> <span>Chủ</span>");
    expect(out).toContain("Contributor:");
    expect(out).toContain("Reviewer:");
    expect(out).toContain("Nội dung");
    expect(out).toContain("Chưa đủ điều kiện điều phối");
    expect(out).toContain("Ưu tiên");
    expect(out).toContain("Trung bình");
  });

  it("starts with loading text (no data yet)", () => {
    const out = html(
      <TaskDetail
        api={api}
        projectId={PROJECT_ID}
        taskId={TASK_A}
        refreshKey={0}
        agents={[]}
        projectTasks={[]}
        projectDependencies={[]}
        graphLoaded={false}
        onChanged={noop}
        onOpen={noop}
      />,
    );
    expect(out).toContain(DETAIL_LOADING_TEXT);
  });
});

describe("TaskForm", () => {
  const agents = [makeAgent({ agentId: AGENT_OWNER, name: "Chủ" }), makeAgent({ agentId: AGENT_REVIEWER, name: "Duyệt", lifecycle: "deleted" })];
  const props = { agents, busy: false, message: null, submitLabel: "Lưu", onChange: noop, onSubmit: noop };

  it("labels every input and links errors with aria-describedby, per field and per criterion", () => {
    const out = html(
      <TaskForm
        mode="create"
        values={{ ...EMPTY_FORM, criteria: [{ key: 0, description: "", required: true }] }}
        errors={{ title: "Không được để trống.", "criterion-0": "Không được để trống.", ownerAgentId: "Lỗi owner" }}
        {...props}
      />,
    );
    for (const field of ["title", "description", "priority", "ownerAgentId", "criterion-0"]) {
      expect(out).toContain(`for="task-field-${field}"`);
      expect(out).toContain(`id="task-field-${field}"`);
    }
    expect(out).toContain('aria-describedby="task-field-title-error"');
    expect(out).toContain('id="task-field-title-error"');
    expect(out).toContain('aria-describedby="task-field-criterion-0-error"');
    expect(out).toContain('id="task-field-criterion-0-error"');
    expect(out).toContain("Lỗi: Lỗi owner");
    expect(out).toContain('aria-invalid="true"');
    expect(PRIORITY_OPTIONS.map((option) => option.label)).toEqual(["Cao", "Trung bình", "Thấp"]);
    expect(out).toContain("Contributor");
    expect(out).toContain("Reviewer");
    expect(out).toContain("Bắt buộc");
    expect(out).toContain("Thêm tiêu chí");
  });

  it("does not allow picking a deleted agent and hides criteria editing when editing a task", () => {
    const create = html(<TaskForm mode="create" values={EMPTY_FORM} errors={{}} {...props} />);
    expect(create).toContain("Chủ");
    expect(agentOptions(agents, [])).toEqual([
      { agentId: AGENT_OWNER, label: "Chủ", disabled: false },
      { agentId: AGENT_REVIEWER, label: "Duyệt (đã xóa, không chọn được)", disabled: true },
    ]);
    expect(create).toContain('type="checkbox"');
    expect(create).toContain("disabled");
    const edit = html(<TaskForm mode="edit" values={EMPTY_FORM} errors={{}} {...props} />);
    expect(edit).not.toContain("Thêm tiêu chí");
    expect(edit).toContain("không sửa được sau khi tạo");
  });

  it("announces form messages with a live role and disables fields while busy", () => {
    const out = html(<TaskForm mode="edit" values={EMPTY_FORM} errors={{}} {...props} busy message={{ tone: "error", text: "Hỏng" }} />);
    expect(out).toContain('role="alert"');
    expect(out).toContain("Hỏng");
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("disabled");
  });
});

describe("tasks route", () => {
  const render = (path: string): string =>
    html(
      <StaticRouter location={path}>
        <AppRoutes />
      </StaticRouter>,
    );

  it("renders the real page (not the placeholder) and loads projects first", () => {
    const out = render("/tasks");
    expect(out).not.toContain("Chưa triển khai");
    expect(out).toMatch(/<h1[^>]*>Tasks<\/h1>/);
    expect(out).toContain("Đang tải danh sách project…");
    expect(out).not.toContain("<style");
  });

  it("keeps the navigation entry for /tasks pointing at the real page", () => {
    expect(render("/tasks?project=11111111-1111-4111-8111-111111111111&task=abc")).toMatch(/<h1[^>]*>Tasks<\/h1>/);
  });
});
