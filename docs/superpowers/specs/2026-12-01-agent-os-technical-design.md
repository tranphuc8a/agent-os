# Agent OS — Tài liệu thiết kế kỹ thuật

**Ngày:** 2026-12-01
**Trạng thái:** Draft — chờ người dùng duyệt
**Nguồn yêu cầu:** [docs/spec.md](../../spec.md), [đặc tả module](../../modules/README.md)
**Mục đích:** Chốt kiến trúc và contract để lập plan triển khai nhất quán cho coding agent.

> **Supersession notice (2026-12-03):** The approved [local webapp architecture design](2026-12-03-agent-os-webapp-architecture-design.md) supersedes this document's Electron deployment and process-boundary decisions. The Electron main/preload/renderer, IPC, and desktop deployment sections below are historical rationale, not the active architecture. Product requirements, priorities, and scope remain authoritative and unchanged; unrelated rationale in this document is preserved as historical context.

## 1. Ý định và lý do

Chuyển bộ yêu cầu sản phẩm đã có thành thiết kế kỹ thuật đủ rõ để nhiều coding agent có thể triển khai theo một plan mà không tự đặt các API, trạng thái, schema hoặc chính sách bảo mật không tương thích. Đây là thiết kế cho ứng dụng local-first, single-user, đa runtime trên Ubuntu/Linux và Windows; không phải tài liệu mô tả một codebase hiện hữu.

Repository hiện chỉ có tài liệu, chưa có mã nguồn, package manifest hay framework để kế thừa. Vì vậy lựa chọn kỹ thuật bên dưới là cơ sở thiết kế được đề xuất; user đã chọn Electron + TypeScript/React + SQLite làm stack đầu vào cho tài liệu này. Các điểm vẫn ảnh hưởng đáng kể đến cách triển khai được gửi qua builder check trước khi plan.

## 2. Mục tiêu

- Tạo một kiến trúc chung với module boundaries, data ownership và contract dùng nhất quán.
- Mô tả đường đi của command, event, state và evidence giữa UI, orchestrator, runtime adapter và persistence.
- Giữ P0 có thể triển khai/kiểm thử độc lập; giữ P1/P2 tách khỏi tiêu chí MVP.
- Cho coding agent biết interface nào phải dùng, state nào được sở hữu ở đâu, và test nào chứng minh behavior.
- Hỗ trợ thêm runtime/module sau này mà không làm renderer truy cập trực tiếp filesystem, process hoặc database.

## 3. Không mục tiêu và chống mục tiêu

- Không thay đổi vision, FR, UI requirements, success criteria hoặc mức ưu tiên trong `docs/spec.md`.
- Không triển khai ứng dụng, cài dependency, tạo scaffold hoặc viết code trong tài liệu này.
- Không thiết kế cloud service, multi-user sync, remote execution hay marketplace.
- Không bật P1/P2 trong MVP chỉ vì đã có module hoặc interface mở rộng.
- Không coi stdout text là state/evidence cho task, approval, run hay delivery.
- Không cho renderer thực thi shell, truy cập SQLite hoặc đọc filesystem tùy ý.

## 4. Ràng buộc được kế thừa

- Local-first, một người dùng trên một máy; Ubuntu/Linux và Windows là nền tảng đầu tiên.
- Runtime MVP: Claude Code CLI và Gemini CLI khi đã cài/cấu hình; capability P0 là `start`, `output`, `stop`.
- Runtime-specific controls chỉ dùng sau capability check.
- In-workspace access được grant; hành động destructive hoặc ngoài workspace cần approval.
- Dependency graph không có cycle; prerequisite lỗi/chưa đạt chặn task phụ thuộc.
- Task/run chỉ hoàn tất khi tiêu chí nghiệm thu có evidence đã xác minh.
- Chỉ step an toàn đã được xác định mới auto-resume.
- Người dùng đặt concurrency/retry và xác nhận từng run; không tự đặt default cố định.
- P0 là điều kiện cho MVP; P1/P2 vẫn deferred.

## 5. Các phương án kiến trúc đã cân nhắc

1. **Một process desktop không tách ranh giới.** Dễ tạo nhanh nhưng trộn UI, filesystem, process và persistence; khó giới hạn quyền của renderer và khó cho agent chia việc độc lập. Không chọn.
2. **Electron main/preload/renderer với module services trong main.** Giữ tương tác CLI/filesystem/database ở một process tin cậy, renderer là UI, IPC là boundary có kiểu. Dùng hệ sinh thái Node cho runtime cục bộ; trade-off là ứng dụng desktop nặng hơn và cần harden Electron. **Chọn làm cơ sở** theo lựa chọn stack của người dùng.
3. **Desktop UI gọi một local HTTP service riêng.** Tách service rõ nhưng thêm listener, lifecycle, auth/port và attack surface cho single-user local app. Không chọn làm MVP; có thể đánh giá lại nếu cần remote/local API sau này.

Tổ chức tài liệu chọn: một bộ kiến trúc/contracts chung cộng với tài liệu thiết kế từng module. Tài liệu đơn sẽ quá lớn; thiết kế chỉ theo vertical slice khó giữ contract module và truy vết 16 module requirement nhất quán.

## 6. Kiến trúc đề xuất

```text
┌──────────────────── Electron renderer ────────────────────┐
│ React UI · routes · forms · timeline · state projections   │
│ Không có Node integration, filesystem, process hoặc SQLite │
└──────────────────────────┬─────────────────────────────────┘
                           │ typed, validated IPC
┌──────────────────────────▼─────────────────────────────────┐
│ Preload: allow-listed API qua contextBridge                 │
└──────────────────────────┬─────────────────────────────────┘
                           │
┌──────────────────────────▼─────────────────────────────────┐
│ Electron main (Node.js)                                    │
│ IPC handlers → application use cases → domain modules      │
│ Runtime adapters · permission boundary · scheduler          │
│ SQLite repositories · event journal · recovery              │
└─────────────┬───────────────────────────┬──────────────────┘
              │ spawn/output/stop         │ transactions
┌─────────────▼────────────┐     ┌────────▼─────────────────┐
│ Claude/Gemini adapters   │     │ SQLite local database   │
│ process + capability     │     │ migrations + event data │
└──────────────────────────┘     └──────────────────────────┘
```

### 6.1 Process boundaries

- **Renderer:** React + TypeScript; chỉ render state và gửi user intent qua preload API. Không nhận `ipcRenderer` trực tiếp.
- **Preload:** `contextBridge` chỉ expose các method/event cụ thể đã được allow-list; không expose generic `send(channel, payload)`, `require`, `fs`, `child_process` hoặc database handle.
- **Main:** sở hữu domain use cases, validation, process lifecycle, authorization, SQLite và event publication. Handler xác thực payload trước khi gọi use case.
- **Runtime adapter:** một adapter cho mỗi CLI, dùng chung contract. Adapter báo capability/evidence, process events, errors và lifecycle; không sở hữu project/task/run state.
- **Domain modules:** tách theo MOD-01–MOD-16. Module sở hữu state semantics của entity đã định nghĩa trong yêu cầu; các module khác gọi application contract, không sửa state bằng side effect ngầm.
- **SQLite:** chỉ main process truy cập; schema thay đổi qua migration có version.

### 6.2 Module ownership

| Bounded context | Module owner | Trách nhiệm chính |
|---|---|---|
| Runtime/agent/project/task/session | MOD-01–MOD-05 | Runtime capability, agent config/snapshot, workspace, task/dependency, session process state |
| Collaboration/orchestration | MOD-06–MOD-07 | Message/handoff, workflow definition/run/snapshot, scheduler và retry |
| Observability/authorization | MOD-08–MOD-09 | Timeline projection/realtime; grants, approval và audit |
| Optional ecosystem | MOD-10–MOD-13 | Skills/tools, MCP, usage analytics nâng cao, memory/context; P1 theo requirement |
| Artifact/UI/reliability | MOD-14–MOD-16 | Artifact provenance, renderer experience, persistence/reconnect/recovery |

MOD-15 là renderer composition layer: không sở hữu business state. MOD-16 sở hữu persistence/recovery mechanisms nhưng không ghi đè state semantics của các module khác.

## 7. Contract dùng chung

### 7.1 Command và IPC

- UI gửi **intent command** có schema cụ thể; main process xác thực, kiểm tra quyền, thực thi use case và trả response có kiểu.
- Command thành công trả entity/result và evidence reference; lỗi trả envelope có `code`, `message`, `source`, `entityId` nếu có, `retryable` và `correlationId`.
- Stream output/state dùng subscription có định danh. Renderer có thể unsubscribe; main process áp dụng backpressure/batching cho output lớn.
- Mọi command có side effect phải idempotent hoặc có `commandId` để nhận diện retry; không retry action không rõ kết quả nếu chưa xác định an toàn.
- Dùng schema validation runtime tại IPC boundary (đề xuất Zod); type TypeScript không thay thế validation payload lúc chạy.

### 7.2 Domain event và state

Event dùng envelope chuẩn:

```ts
type DomainEvent<T> = {
  eventId: string;
  entityType: string;
  entityId: string;
  eventType: string;
  occurredAt: string;
  source: string;
  correlationId: string;
  sequence?: number;
  payload: T;
};
```

- ID là UUID; thời gian trao đổi/lưu ở UTC ISO-8601.
- Event đã xác nhận lưu không bị sửa/xóa; sửa state tạo event mới.
- Entity state hiện tại là projection có thể dựng/đối chiếu từ event; một event đến trễ không được lùi projection mới hơn nếu sequence/evidence cho biết nó cũ.
- `unknown`, `pending`, `failed`, `denied`, `unavailable` là trạng thái khác nhau; không dùng empty/default/zero để biểu diễn thiếu evidence.
- Ghi state và event liên quan trong cùng SQLite transaction; publish UI event sau commit. Crash trước publish được khôi phục từ persisted events/state.
- Bản ghi event là audit/timeline, không áp dụng event-sourcing cho mọi bảng nếu không cần.

### 7.3 Entity contracts

Shared contract phải định nghĩa ID, foreign-key/reference, owner module và state machine cho: Runtime/CapabilityEvidence, Agent/AgentSnapshot, Project/WorkspaceGrant, Task/Dependency/AcceptanceCriterion, WorkflowDefinition/Run/RunSnapshot/Node/Attempt, Session, Message/Handoff, Approval/AuditRecord, Artifact, UsageRecord và DomainEvent.

Ràng buộc không thể nới lỏng:

- Dependency là DAG; dependent chỉ dispatch khi prerequisite đạt.
- Task `completed` cần tất cả acceptance criteria bắt buộc verified.
- Run snapshot không đổi sau khi run bắt đầu.
- `Run paused` là scheduler đã ngừng dispatch node mới; không hàm ý runtime/session đang active đã pause. Native session/step controls cần capability riêng.
- Approval chỉ cho action/target/scope cụ thể; approval persistence và action success là hai evidence riêng.
- Message `sent`/`received`, persistence `confirmed`, runtime `stopped`, task/run `completed` cần evidence riêng.

### 7.4 Error contract

Không nuốt lỗi hoặc trả fallback dạng success. Lỗi nghiệp vụ có code ổn định, source module, entity/correlation và next action khi biết; lỗi OS/runtime/storage giữ underlying cause có cấu trúc nhưng không đưa secret vào UI/log. Retry được đánh dấu riêng, không suy ra retryable chỉ từ exception type.

## 8. Persistence và recovery đề xuất

- Dùng SQLite trong thư mục dữ liệu ứng dụng của user; đường dẫn dữ liệu, backup/export và retention chính xác để module design/plan chốt.
- Dùng foreign keys, migration có version, transaction cho command thay đổi nhiều entity và event; pagination cho output/timeline.
- Bảng state owner và event journal cùng transaction; indexes theo entity ID, project/run ID, timestamp và event ID.
- SQLite chỉ mở trong main process; khi đóng bất thường, lần khởi động tiếp theo chạy migration/recovery check trước khi cho run mới.
- State `confirmed` chỉ sau commit thành công. Nếu process mất kết nối nhưng database còn, UI giữ last-known state và `disconnected/out-of-sync`; không báo sync hoàn tất trước reconciliation.
- Recovery gọi policy module sở hữu state; MOD-16 không tự hoàn tất task/run và chỉ auto-resume step có safe-resume evidence.
- Cần review builder về encryption/OS keychain cho credentials MCP/runtime và retention/backup trước khi đóng schema.

## 9. Runtime, scheduler và workspace security

- Chỉ main process có thể spawn process. Runtime được đăng ký bằng executable path; gọi executable với argv đã tách, không qua shell string.
- Adapter contract gồm discovery/health, capability check, start, output stream và stop. Capability unsupported/unknown không giả lập thành supported.
- Process execution dùng transport abstraction; mặc định dùng `child_process.spawn` không shell. Cần xác minh runtime có yêu cầu PTY/interactive input nào cho P0 trước khi khóa transport.
- Stop có timeout và evidence; không suy ra child/descendant đã dừng chỉ từ UI disconnect.
- Scheduler có dispatch gate theo run state, DAG evaluator, per-run concurrency/retry đã user-confirmed. Pause chặn node mới; active nodes/session giữ trạng thái runtime thực tế.
- Workspace guard canonicalize đường dẫn, kiểm tra symlink/scope và action trước execution. Renderer không truyền command shell tự do; user confirmation/approval gắn action/target/scope/run cụ thể.
- Electron mặc định `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` khi tương thích; CSP hạn chế resource. Không đưa secret vào renderer, domain event hoặc log.

## 10. Cấu trúc code đích đề xuất

```text
src/
  main/
    bootstrap/
    ipc/
    application/
    domain/
      runtime/ agents/ projects/ tasks/ sessions/
      collaboration/ orchestration/ observability/ permissions/
      tools/ mcp/ usage/ memory/ artifacts/ reliability/
    infrastructure/
      sqlite/ runtime-adapters/ filesystem/ logging/
  preload/
    index.ts
    api.ts
  renderer/
    app/
    routes/
    features/
    components/
  shared/
    contracts/
    schemas/
    errors/
tests/
  unit/
  integration/
  e2e/
```

Đây là đề xuất khởi điểm, không yêu cầu tách một package/deployable process cho mỗi module. Chỉ tách thêm package khi có dependency boundary hoặc build/test isolation thật sự.

## 11. Kiểm thử và Definition of Done

- **Unit:** state machine, dependency DAG, scheduler pause gate, retry policy, permission path scope, capability interpretation, validation/error mapping.
- **Integration:** SQLite migrations/transactions/uniqueness, IPC validation/authorization, runtime-adapter contract với fake process, event replay/idempotency/recovery.
- **E2E:** onboarding runtime, project/task/run, approval, pause scheduler khi native pause không có, reconnect/error and artifact lineage; test không yêu cầu runtime thật.
- **Adapter acceptance:** smoke tests riêng trên Linux và Windows với runtime cài thật ở CI/runner phù hợp; lỗi runtime absence không làm unit suite thất bại.
- Mỗi module design phải map interface và tests về các requirement IDs; P1/P2 tests không chặn MVP release.
- Mọi success assertion có evidence source; không test bằng cách dò wording terminal như nguồn duy nhất.

## 12. Bộ tài liệu thiết kế sẽ tạo sau khi design này được duyệt

```text
docs/design/
  README.md
  architecture.md
  contracts.md
  modules/
    01-runtime-manager.md
    ...
    16-reliability-recovery.md
```

- `README.md`: thứ tự đọc, liên kết requirement, status P0/P1/P2 và quy ước cập nhật.
- `architecture.md`: sơ đồ process, trust boundary, module ownership, startup/shutdown, packaging và kiến trúc runtime.
- `contracts.md`: logical data model/constraints, command/event/error/IPC contract, state ownership và cross-module invariants.
- Mỗi module design: requirement IDs; components/files dự kiến; public interfaces; state/data/persistence; sequence/behavior; errors/permissions/recovery; P0/P1 boundary; test cases và phụ thuộc.
- Bao phủ đủ 16 modules. Module P0 có implementation contract chi tiết; module chỉ P1/P2 ghi rõ chưa thuộc MVP và chỉ chốt boundary cần thiết, không thiết kế để vô tình triển khai sớm.
- `docs/spec.md` và `docs/modules/*.md` tiếp tục là nguồn product requirements; design documents bổ sung decisions kỹ thuật, không sửa nghĩa requirement.

## 13. Các quyết định và phần để builder/plan chốt

Đã chọn trong cuộc trao đổi:

- Tổ chức: architecture/contracts chung cộng thiết kế theo module.
- Stack làm cơ sở tài liệu: Electron + TypeScript/React + SQLite.

Đề xuất của tài liệu này (chưa được hiểu là đã chốt ngoài các lựa chọn trên):

- Main/preload/renderer boundary; typed, validated IPC; SQLite chỉ trong main; transactional event journal; một process desktop không có local HTTP server.
- Không shell-string execution; adapter-specific process transport; P0 scheduler pause độc lập native runtime pause.
- Code organization theo domain module nhưng một ứng dụng/build; P1/P2 không bắt buộc MVP.

Để builder hoặc implementation plan quyết định sau khi xử lý câu hỏi quan trọng:

- Có cần PTY/interactive terminal input cho Claude Code CLI hoặc Gemini CLI trong P0, và process tree stop chuẩn trên Windows/Linux ra sao.
- SQLite driver/migration mechanism và cách gọi DB không block event loop.
- Credentials/secret storage (OS keychain, encryption, hoặc không lưu credential ứng dụng nếu CLIs tự quản lý).
- Chi tiết runtime command/adapter contract sau khi xác minh CLI versions đang hỗ trợ.
- Các giới hạn cụ thể cho output buffer, event retention, pagination, backup/export và update/packaging.
- Framework/router/state library cho React; chỉ chọn nếu cần để định nghĩa interface/tests, không thêm dependency chỉ vì thuận tiện.

## 14. Câu hỏi builder check

Trước khi lập plan, một builder độc lập sẽ kiểm tra: liệu boundaries, contracts, module docs và các quyết định để lại có đủ để chia thành implementation tasks nhất quán mà không phải đoán về những điểm làm thay đổi behavior, security hoặc package structure hay không. Những câu trả lời có thể đổi implementation đáng kể sẽ được hỏi người dùng một lượt trước khi chốt design.
