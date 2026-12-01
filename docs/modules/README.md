# Danh mục đặc tả module

Tài liệu này là mục lục và ma trận truy vết cho các đặc tả module của Agent OS. `docs/spec.md` vẫn là nguồn sự thật cho phạm vi sản phẩm, FR-001–FR-060, mức ưu tiên và giả định; tài liệu module chỉ phân rã và liên kết tới các yêu cầu đó.

## Quy ước

- Mã `MOD-01`–`MOD-16` là định danh ổn định của module; không đổi mã khi đổi tên hoặc sắp xếp lại tài liệu.
- Giữ nguyên ID và mức ưu tiên FR trong `docs/spec.md`. FR được nhiều module thực hiện sẽ ghi rõ module sở hữu chính và các module phối hợp trong ma trận.
- Mức ưu tiên ở danh mục mô tả phạm vi module: P0 là bắt buộc cho MVP; các phần P1/P2 (nếu có) vẫn nằm ngoài tiêu chí nghiệm thu MVP.
- Thiết kế kỹ thuật tương ứng được duy trì trong [bộ thiết kế Agent OS](../design/README.md).

## Cấu trúc thống nhất của đặc tả module

Mỗi đặc tả module dùng cấu trúc đã duyệt:

1. Mục đích và giá trị người dùng.
2. Phạm vi và mức ưu tiên; phần không thuộc module.
3. Vai trò người dùng và module liên quan.
4. Điều kiện trước và luồng chính.
5. Yêu cầu chi tiết có ID module ổn định, mức ưu tiên và liên kết FR gốc.
6. Trạng thái, dữ liệu/đầu ra người dùng cần thấy và quy tắc xác thực.
7. Lỗi, tình huống biên, quyền và khả năng khôi phục.
8. Tiêu chí nghiệm thu Given/When/Then cho luồng chính và tình huống lỗi.
9. Phụ thuộc và câu hỏi để lại cho giai đoạn plan.

## Danh mục module

| ID | Module | Ưu tiên | FR liên quan | Phụ thuộc / tích hợp | Đặc tả |
|---|---|---|---|---|---|
| MOD-01 | Runtime Manager | P0 | FR-001–FR-003, FR-012 | — | [Thiết kế MOD-01](../design/modules/01-runtime-manager.md) |
| MOD-02 | Agent Registry | P0; template và skill/tool P1 | FR-009–FR-014 | MOD-01 | [Thiết kế MOD-02](../design/modules/02-agent-registry.md) |
| MOD-03 | Project Management | P0 | FR-015–FR-016, FR-041 | — | [Thiết kế MOD-03](../design/modules/03-project-management.md) |
| MOD-04 | Task Management | P0 | FR-017–FR-019, FR-025 | MOD-03 | [Thiết kế MOD-04](../design/modules/04-task-management.md) |
| MOD-05 | Session & Terminal | P0; điều khiển riêng runtime tùy capability | FR-004–FR-008, FR-038–FR-039 | MOD-01–MOD-04 | [Thiết kế MOD-05](../design/modules/05-session-terminal.md) |
| MOD-06 | Collaboration Engine | P0 | FR-026–FR-029 | MOD-02, MOD-04–MOD-05 | [Thiết kế MOD-06](../design/modules/06-collaboration-engine.md) |
| MOD-07 | Workflow & Orchestration | P0; visual editor và dynamic orchestration P1 | FR-023–FR-025, FR-030–FR-033, FR-037–FR-038, FR-045 | MOD-04–MOD-06; tích hợp MOD-09, MOD-16 | [Thiết kế MOD-07](../design/modules/07-workflow-orchestration.md) |
| MOD-08 | Observability | P0; tìm kiếm lịch sử nâng cao P1 | FR-034–FR-036, FR-039–FR-040, FR-060 | MOD-05–MOD-07, MOD-16 | [Thiết kế MOD-08](../design/modules/08-observability.md) |
| MOD-09 | Permissions & Approval | P0; cấu hình quyền chi tiết và mức tự chủ P1 | FR-041–FR-048 | MOD-03, MOD-07; enforcement tích hợp MOD-10–MOD-11 | [Thiết kế MOD-09](../design/modules/09-permissions-approval.md) |
| MOD-10 | Skills & Tools | P1 | FR-014, FR-042, FR-053 | MOD-02, MOD-09 | [Thiết kế MOD-10](../design/modules/10-skills-tools.md) |
| MOD-11 | MCP Manager | P1 | FR-047, FR-053 | MOD-09–MOD-10 | [Thiết kế MOD-11](../design/modules/11-mcp-manager.md) |
| MOD-12 | Usage Analytics | P0 ghi nhận và phân loại usage; báo cáo chi tiết/ngân sách P1 | FR-049–FR-052 | MOD-01, MOD-05, MOD-07–MOD-08 | [Thiết kế MOD-12](../design/modules/12-usage-analytics.md) |
| MOD-13 | Memory & Context | P1 | FR-054–FR-055 | MOD-02, MOD-04, MOD-06 | [Thiết kế MOD-13](../design/modules/13-memory-context.md) |
| MOD-14 | Artifacts & Files | P0 liên kết artifact; phiên bản/xem trước/diff P1 | FR-020–FR-022 | MOD-03–MOD-05, MOD-07 | [Thiết kế MOD-14](../design/modules/14-artifacts-files.md) |
| MOD-15 | UI Experience | P0 trải nghiệm cốt lõi | FR-034–FR-040; UI-001–UI-008 | Tích hợp MOD-01–MOD-14 và MOD-16 | [Thiết kế MOD-15](../design/modules/15-ui-experience.md) |
| MOD-16 | Reliability & Recovery | P0 | FR-056–FR-060 | MOD-01, MOD-05, MOD-07–MOD-09, MOD-14 | [Thiết kế MOD-16](../design/modules/16-reliability-recovery.md) |

## Ma trận truy vết FR

“Chính” là module sở hữu hành vi sản phẩm của FR. “Phối hợp” là module cần tích hợp để đáp ứng FR; các hàng có nhiều module được đánh dấu **cross-cutting** để thể hiện rõ trách nhiệm liên module.

| FR | Ưu tiên gốc | Module sở hữu / phối hợp |
|---|---|---|
| FR-001 | P0 | MOD-01 — Runtime Manager (chính) |
| FR-002 | P0 | MOD-01 — Runtime Manager (chính) |
| FR-003 | P0 | MOD-01 — Runtime Manager (chính) |
| FR-004 | P0 | MOD-05 — Session & Terminal (chính) |
| FR-005 | P0 | **Cross-cutting:** MOD-05 (chính), MOD-02, MOD-03, MOD-04 |
| FR-006 | P0 | **Cross-cutting:** MOD-05 (chính), MOD-08 |
| FR-007 | P0 | **Cross-cutting:** MOD-05 (chính), MOD-08, MOD-15 |
| FR-008 | P1 | **Cross-cutting:** MOD-05 (chính), MOD-01 (xác nhận capability) |
| FR-009 | P0 | MOD-02 — Agent Registry (chính) |
| FR-010 | P0 | MOD-02 — Agent Registry (chính) |
| FR-011 | P0 | MOD-02 — Agent Registry (chính) |
| FR-012 | P0 | **Cross-cutting:** MOD-02 (chính), MOD-01 (capability runtime) |
| FR-013 | P1 | MOD-02 — Agent Registry (chính) |
| FR-014 | P1 | **Cross-cutting:** MOD-02 (chính), MOD-10 |
| FR-015 | P0 | MOD-03 — Project Management (chính) |
| FR-016 | P0 | MOD-03 — Project Management (chính) |
| FR-017 | P0 | MOD-04 — Task Management (chính) |
| FR-018 | P0 | MOD-04 — Task Management (chính) |
| FR-019 | P0 | MOD-04 — Task Management (chính) |
| FR-020 | P0 | MOD-14 — Artifacts & Files (chính) |
| FR-021 | P1 | MOD-14 — Artifacts & Files (chính) |
| FR-022 | P1 | MOD-14 — Artifacts & Files (chính) |
| FR-023 | P0 | MOD-07 — Workflow & Orchestration (chính) |
| FR-024 | P0 | MOD-07 — Workflow & Orchestration (chính) |
| FR-025 | P0 | **Cross-cutting:** MOD-07 (chính), MOD-04 (dependency task) |
| FR-026 | P0 | MOD-06 — Collaboration Engine (chính) |
| FR-027 | P0 | MOD-06 — Collaboration Engine (chính) |
| FR-028 | P0 | MOD-06 — Collaboration Engine (chính) |
| FR-029 | P0 | MOD-06 — Collaboration Engine (chính) |
| FR-030 | P0 | MOD-07 — Workflow & Orchestration (chính) |
| FR-031 | P0 | MOD-07 — Workflow & Orchestration (chính) |
| FR-032 | P1 | MOD-07 — Workflow & Orchestration (chính) |
| FR-033 | P1 | MOD-07 — Workflow & Orchestration (chính) |
| FR-034 | P0 | **Cross-cutting:** MOD-08 (chính), MOD-15 (hiển thị); MOD-07 cung cấp trạng thái run |
| FR-035 | P0 | **Cross-cutting:** MOD-08 (chính), MOD-15 (hiển thị) |
| FR-036 | P0 | **Cross-cutting:** MOD-08 (chính), MOD-15 (hiển thị) |
| FR-037 | P0 | **Cross-cutting:** MOD-07 (chính), MOD-15 (điều khiển) |
| FR-038 | P0 | **Cross-cutting:** MOD-07 (chính), MOD-05 (capability session), MOD-15 (giao diện) |
| FR-039 | P0 | **Cross-cutting:** MOD-08 (chính), MOD-05 (session liên quan), MOD-15 (điều hướng) |
| FR-040 | P1 | **Cross-cutting:** MOD-08 (chính), MOD-15 (giao diện tìm kiếm/lọc) |
| FR-041 | P0 | **Cross-cutting:** MOD-03 (workspace), MOD-09 (quyền truy cập) |
| FR-042 | P0 | **Cross-cutting:** MOD-09 (chính), MOD-10–MOD-11 (enforcement tool) |
| FR-043 | P0 | MOD-09 — Permissions & Approval (chính) |
| FR-044 | P0 | MOD-09 — Permissions & Approval (chính) |
| FR-045 | P0 | **Cross-cutting:** MOD-09 (chính, giới hạn), MOD-07 (thực thi run) |
| FR-046 | P0 | MOD-09 — Permissions & Approval (chính) |
| FR-047 | P1 | **Cross-cutting:** MOD-09 (chính), MOD-10–MOD-11 (quyền tích hợp) |
| FR-048 | P1 | MOD-09 — Permissions & Approval (chính) |
| FR-049 | P0 | MOD-12 — Usage Analytics (chính) |
| FR-050 | P0 | MOD-12 — Usage Analytics (chính) |
| FR-051 | P1 | MOD-12 — Usage Analytics (chính) |
| FR-052 | P1 | MOD-12 — Usage Analytics (chính) |
| FR-053 | P1 | **Cross-cutting:** MOD-10 (skill/tool registry), MOD-11 (MCP server) |
| FR-054 | P1 | MOD-13 — Memory & Context (chính) |
| FR-055 | P1 | MOD-13 — Memory & Context (chính) |
| FR-056 | P0 | MOD-16 — Reliability & Recovery (chính) |
| FR-057 | P0 | **Cross-cutting:** MOD-16 (chính, giới hạn tải), MOD-08 (hiển thị lịch sử) |
| FR-058 | P0 | **Cross-cutting:** MOD-16 (chính), MOD-01/MOD-05/MOD-10 (nguồn lỗi) |
| FR-059 | P0 | MOD-16 — Reliability & Recovery (chính) |
| FR-060 | P0 | **Cross-cutting:** MOD-16 (chính, reconnect), MOD-08 (đồng bộ timeline) |

## Ma trận ánh xạ tiêu chí thành công

| SC | Module liên quan | Bằng chứng/kiểm chứng chính |
|---|---|---|
| SC-001 | MOD-01, MOD-02, MOD-03, MOD-07, MOD-15 | Phát hiện runtime, tạo agent/project và khởi chạy run qua luồng cấu hình; xác nhận usability đầu cuối với tối đa ba màn hình cấu hình chính. |
| SC-002 | MOD-07, MOD-08, MOD-15 | Trạng thái run/agent/task hiển thị từ event thực tế; kiểm thử usability xác nhận ít nhất 90% người tham gia phân biệt đúng running, waiting và failed từ màn hình run, không cần đọc terminal output thô. |
| SC-003 | MOD-08, MOD-15, MOD-16 | Với event nội bộ đã được nhận, ít nhất 95% cập nhật trạng thái hiển thị trong vòng 1 giây trên máy thử nghiệm mục tiêu; đo từ lúc tiếp nhận event đến lúc UI hiển thị. |
| SC-004 | MOD-08, MOD-15 | Điều hướng, lọc metadata và cập nhật trạng thái cục bộ đạt p95 dưới 300 ms trong bộ kiểm thử hiệu năng. |
| SC-005 | MOD-07, MOD-15, MOD-16 | Người dùng có thể pause/stop run và thấy xác nhận trạng thái trong vòng 2 giây ở 95% trường hợp ứng dụng kiểm soát được; ngoại lệ runtime phải hiển thị rõ. |
| SC-006 | MOD-03, MOD-04, MOD-08, MOD-16 | Cấu hình/task/run/event/approval đã lưu truy cập sau restart; run không thể khôi phục được đánh dấu cần xử lý thay vì completed. |
| SC-007 | MOD-04, MOD-07 | Kịch bản ít nhất 5 agent và 10 task dependency xác nhận đồng thời có giới hạn, dependency bị chặn/hoàn thành theo trạng thái thực tế. |
| SC-008 | MOD-09 | Approval, denial và thay đổi quyền tạo audit record có chủ thể, hành động, đối tượng và thời điểm. |
| SC-009 | MOD-12, MOD-15 | Mọi usage hiển thị có nhãn source/reliability `reported`, `estimated` hoặc `unavailable`; UI không trình bày giá trị không xác định như chính thức. |
| SC-010 | MOD-09, MOD-15 | Hành động bị từ chối do quyền nêu agent, action và scope; không thực thi và tạo audit record nhìn thấy được. |
| SC-011 | MOD-08, MOD-15, MOD-16 | Reconnect hiển thị disconnected/out-of-sync, đồng bộ trạng thái mới nhất và loại bỏ trùng event theo định danh ổn định. |
| SC-012 | MOD-08, MOD-14, MOD-15, MOD-16 | Kịch bản MVP đầu cuối truy vết artifact qua task/run và báo cáo cuối không tuyên bố completion nếu thiếu evidence; báo cáo cuối vẫn nêu artifact, lỗi và usage. |

## Ràng buộc được kế thừa

- Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.
- Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.
- Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.
- Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.
- Không thay đổi phạm vi hoặc ý nghĩa FR đã có trong `docs/spec.md`.
