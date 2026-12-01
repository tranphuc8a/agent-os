# Agent OS Module Specifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expand the approved Agent OS product specification into linked, testable module specifications with acceptance criteria and traceability to FR-001–FR-060.

**Architecture:** Keep `docs/spec.md` as the product-level source of truth. Add a module index and 16 focused Markdown specifications, grouped by product responsibility, with stable module requirement IDs and acceptance scenarios. Preserve implementation choices for the later technical plan.

**Tech Stack:** Markdown documentation only; no application code or dependencies.

**Spec:** [docs/spec.md](../../spec.md), [approved design](../specs/2026-12-01-agent-os-module-specs-design.md)

## Global Constraints

- “Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.”
- “Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.”
- “Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.”
- “Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.”
- “MVP local-first, single-user và multi-agent orchestration vẫn là trọng tâm.”
- P0 là điều kiện cho MVP; P1/P2 không được nâng thành điều kiện nghiệm thu MVP.
- Spec mô tả hành vi sản phẩm, không chốt framework, API, database schema, event payload hay cấu trúc code.
- Áp dụng quyết định đã duyệt: cho phép trong workspace được cấp; approval cho thao tác phá hủy/ngoài workspace; runtime P0 cần start/output/stop; dependency không chu trình và task chỉ hoàn tất khi tiêu chí nghiệm thu được xác minh; recovery tự resume bước an toàn và hỏi người dùng ở bước còn lại; người dùng cấu hình concurrency/retry và xác nhận từng run.

## Review Focus

- Runtime không hỗ trợ control cụ thể: module phải hiển thị capability thiếu và không báo thành công giả; kiểm tra trong Task 2 và Task 3.
- Task dependency cycle hoặc prerequisite thất bại: từ chối cycle, giữ dependent task blocked; kiểm tra trong Task 2 và Task 3.
- Thay đổi cấu hình agent/workflow sau khi run bắt đầu: run cũ giữ snapshot; kiểm tra trong Task 2 và Task 3.
- Quyền vượt workspace hoặc hành động phá hủy: yêu cầu approval và ghi quyết định; kiểm tra trong Task 3 và Task 4.
- Khởi động lại/mất kết nối khi run đang hoạt động: khôi phục bước an toàn, hỏi người dùng với bước khác, đồng bộ event mà không báo hoàn tất giả; kiểm tra trong Task 3 và Task 6.

---

### Task 1: Tạo mục lục module và ma trận truy vết

**Files:**
- Create: `docs/modules/README.md`
- Modify: `docs/spec.md` (thêm liên kết tới tài liệu chi tiết ở phần điều kiện sẵn sàng)

**Interfaces:**
- Consumes: `docs/spec.md` FR-001–FR-060, P0/P1/P2, scope và giả định.
- Produces: danh sách 16 module, ma trận FR-to-module, liên kết tương đối tới từng module spec.

- [ ] **Step 1: Lập ma trận bao phủ FR**

  Với từng FR-001–FR-060, ghi một hoặc nhiều module sở hữu; đánh dấu rõ các yêu cầu cross-cutting thay vì để trống. Giữ nguyên ID và mức ưu tiên gốc.

- [ ] **Step 2: Tạo `docs/modules/README.md`**

  Ghi mục đích, quy ước ID module, cấu trúc thống nhất của module spec, bảng module gồm tên/ưu tiên/FR/phụ thuộc/đường dẫn, và ma trận truy vết đầy đủ.

- [ ] **Step 3: Thêm liên kết từ đặc tả gốc**

  Thêm liên kết từ `docs/spec.md` tới mục lục module; không di chuyển hoặc viết lại yêu cầu gốc.

- [ ] **Step 4: Kiểm tra liên kết và FR**

  Chạy kiểm tra liên kết cục bộ và xác nhận ma trận có đủ 60 ID FR, không có FR bị gán sai mức ưu tiên.

### Task 2: Đặc tả module nền tảng người dùng

**Files:**
- Create: `docs/modules/01-runtime-manager.md`
- Create: `docs/modules/02-agent-registry.md`
- Create: `docs/modules/03-project-management.md`
- Create: `docs/modules/04-task-management.md`
- Create: `docs/modules/05-session-terminal.md`

**Interfaces:**
- Consumes: danh mục và mã FR trong Task 1.
- Produces: yêu cầu module có ID riêng (RM/AG/PR/TK/SS), tiêu chí nghiệm thu cho runtime, agent, project, task và session.

- [ ] **Step 1: Đặc tả Runtime Manager**

  Bao gồm phát hiện/đăng ký runtime, kiểm tra trạng thái/phiên bản, kiểm chứng capability, runtime không cài đặt, lỗi xác thực và bộ capability MVP start/output/stop. Tham chiếu FR-001–FR-003, FR-012.

- [ ] **Step 2: Đặc tả Agent Registry**

  Bao gồm tạo/sửa/sao chép/bật/tắt/xóa, validate runtime compatibility, snapshot cấu hình trong run, template P1 và xử lý agent đang được sử dụng. Tham chiếu FR-009–FR-014.

- [ ] **Step 3: Đặc tả Project Management**

  Bao gồm tạo/sửa/lưu trữ/tìm project, workspace path, trạng thái đường dẫn không hợp lệ hoặc không truy cập được, và liên kết tài nguyên. Tham chiếu FR-015–FR-016, FR-041.

- [ ] **Step 4: Đặc tả Task Management**

  Bao gồm trạng thái, ưu tiên, owner/contributor/reviewer, acceptance criteria, dependency DAG, cycle, prerequisite thất bại và điều kiện không thể hoàn tất khi tiêu chí chưa xác minh. Tham chiếu FR-017–FR-019, FR-025.

- [ ] **Step 5: Đặc tả Session & Terminal**

  Bao gồm tạo/xem/tiếp tục/kết thúc/lưu trữ/đổi tên session, liên kết project/task, output, lỗi, capability-dependent control và trạng thái tách biệt. Tham chiếu FR-004–FR-008, FR-038–FR-039.

- [ ] **Step 6: Kiểm tra module độc lập**

  Với mỗi tài liệu, xác nhận một luồng chính, ít nhất một lỗi/edge case, tiêu chí Given/When/Then và liên kết FR nguồn; sửa các trạng thái hoặc thuật ngữ không nhất quán.

### Task 3: Đặc tả điều phối, cộng tác, quyền và recovery

**Files:**
- Create: `docs/modules/06-collaboration-engine.md`
- Create: `docs/modules/07-workflow-orchestration.md`
- Create: `docs/modules/09-permissions-approval.md`
- Create: `docs/modules/16-reliability-recovery.md`

**Interfaces:**
- Consumes: mô hình project/task/agent/session và acceptance criteria từ Task 2.
- Produces: hợp đồng sản phẩm về message/handoff, run lifecycle, approval, quyền, persistence và recovery.

- [ ] **Step 1: Đặc tả Collaboration Engine**

  Định nghĩa actor/recipient, loại message, trạng thái gửi/nhận, correlation, handoff bắt buộc, message lỗi hoặc trễ, và trách nhiệm owner/contributor/reviewer. Tham chiếu FR-026–FR-029.

- [ ] **Step 2: Đặc tả Workflow & Orchestration**

  Phân biệt definition/run/snapshot; nêu kế hoạch cần user xác nhận, tuần tự/song song, concurrency do user cấu hình, dependency, pause/resume/stop/retry và giới hạn capability runtime. Tách rõ orchestration P0 khỏi visual editor/dynamic orchestration P1. Tham chiếu FR-023–FR-025, FR-030–FR-033, FR-037–FR-038, FR-045.

- [ ] **Step 3: Đặc tả Permissions & Approval**

  Nêu phạm vi workspace được cấp, hành động phá hủy/ngoài workspace cần approval, approve/deny, timeout/chưa quyết định, thay đổi quyền và audit record. Tham chiếu FR-041–FR-048.

- [ ] **Step 4: Đặc tả Reliability & Recovery**

  Nêu trạng thái dữ liệu đã xác nhận lưu, restart, runtime chết, reconnect, event trùng/lệch thứ tự, giới hạn output và khả năng retry. Các bước an toàn được tự resume; bước còn lại yêu cầu quyết định người dùng; trạng thái chưa xác định không được báo completed. Tham chiếu FR-056–FR-060.

- [ ] **Step 5: Kiểm tra giao điểm module**

  Xác nhận task dependency, workflow node, agent/session status và run status không dùng chung một trạng thái sai ngữ cảnh; mọi approval hoặc retry đều có lịch sử và liên kết tới run.

### Task 4: Đặc tả quan sát và hệ sinh thái

**Files:**
- Create: `docs/modules/08-observability.md`
- Create: `docs/modules/10-skills-tools.md`
- Create: `docs/modules/11-mcp-manager.md`
- Create: `docs/modules/12-usage-analytics.md`
- Create: `docs/modules/13-memory-context.md`
- Create: `docs/modules/14-artifacts-files.md`

**Interfaces:**
- Consumes: event/run/message/permission contracts từ Task 3.
- Produces: tiêu chí người dùng quan sát, cấu hình extension, usage provenance, context provenance và artifact lineage.

- [ ] **Step 1: Đặc tả Observability**

  Bao gồm timeline, trạng thái realtime theo event, logs/traces ở mức người dùng, reconnect/replay, lọc/tìm kiếm P1 và lỗi thiếu dữ liệu. Tham chiếu FR-034–FR-036, FR-039–FR-040, FR-060.

- [ ] **Step 2: Đặc tả Skills & Tools**

  Bao gồm vòng đời registry, import/enable/disable/assign, tương thích runtime, quyền, timeout và kết quả tool thất bại. Tham chiếu FR-014, FR-042, FR-053.

- [ ] **Step 3: Đặc tả MCP Manager**

  Bao gồm đăng ký/cấu hình/kết nối/disconnect, discovery tool/resource/prompt, gán quyền, lỗi kết nối và hành động không được hỗ trợ; giữ P1 theo spec gốc. Tham chiếu FR-047, FR-053.

- [ ] **Step 4: Đặc tả Usage Analytics**

  Bao gồm reported/estimated/unavailable, nguồn dữ liệu, phân nhóm theo entity, ngân sách/cảnh báo P1 và xử lý thiếu/không nhất quán. Tham chiếu FR-049–FR-052.

- [ ] **Step 5: Đặc tả Memory & Context**

  Bao gồm phạm vi memory, chọn nguồn theo task, giới hạn context, nguồn gốc/độ mới, nội dung mâu thuẫn và trường hợp không có nguồn phù hợp. Tham chiếu FR-054–FR-055.

- [ ] **Step 6: Đặc tả Artifacts & Files**

  Bao gồm liên kết artifact với project/task/session/run, nguồn tạo, thiếu tệp, thay đổi đồng thời và khả năng xem phiên bản/diff P1. Tham chiếu FR-020–FR-022.

- [ ] **Step 7: Kiểm tra quyền và nguồn gốc**

  Xác nhận tool/MCP không vượt quyền agent, usage không che giấu nguồn, context/artifact truy ngược được tới nguồn tương ứng.

### Task 5: Đặc tả trải nghiệm giao diện

**Files:**
- Create: `docs/modules/15-ui-experience.md`

**Interfaces:**
- Consumes: màn hình/trạng thái và hành động do module specs ở Task 2–4 xác định.
- Produces: tiêu chí nghiệm thu cho điều hướng, màn hình project/task/run/session, trạng thái realtime, responsive feedback và truy vết.

- [ ] **Step 1: Đặc tả thông tin và điều hướng**

  Liệt kê các khu vực điều hướng, quan hệ màn hình, global search/history P1 và điều kiện rỗng/lỗi.

- [ ] **Step 2: Đặc tả Run Center/Canvas**

  Mô tả thông tin bắt buộc về run, task, agent, message, approval, lỗi và hành động pause/resume/stop; bảo đảm trạng thái không chỉ dựa vào màu.

- [ ] **Step 3: Đặc tả trạng thái tương tác**

  Bao gồm loading/empty/error/disconnected/permission-denied/optimistic rollback và điều hướng từ notification hoặc artifact về nguồn. Tham chiếu UI-001–UI-008 và FR-034–FR-040.

- [ ] **Step 4: Kiểm tra khả năng sử dụng**

  Mỗi tiêu chí giao diện phải kiểm tra được bằng quan sát hoặc kịch bản usability và không áp đặt framework hoặc pixel layout.

### Task 6: Hoàn tất ma trận nghiệm thu và quality review

**Files:**
- Modify: `docs/modules/README.md`
- Modify: `docs/spec.md` (chỉ liên kết và điều chỉnh thông tin điều hướng nếu cần)
- Modify: `docs/checklists/requirements.md` (bổ sung checklist module detail nếu phù hợp với cấu trúc hiện tại)

**Interfaces:**
- Consumes: toàn bộ module specs từ Task 1–5.
- Produces: bản đồ FR đầy đủ, checklist đã đánh dấu theo bằng chứng, báo cáo mọi khoảng trống còn lại.

- [ ] **Step 1: Kiểm tra độ phủ**

  Xác nhận FR-001–FR-060 đều được ánh xạ, mỗi requirement chi tiết có ID ổn định, mức ưu tiên, FR nguồn và tiêu chí nghiệm thu.

- [ ] **Step 2: Kiểm tra định dạng/liên kết**

  Chạy `git diff --check`; kiểm tra mọi liên kết file tồn tại và không có placeholder, TODO hoặc `[NEEDS CLARIFICATION]` còn sót.

- [ ] **Step 3: Rà soát nhất quán**

  Đối chiếu trạng thái, quy tắc approval, dependency, recovery, P0/P1/P2 và con số success criteria giữa spec gốc và toàn bộ module docs; ghi lại mọi sai khác có chủ ý.

- [ ] **Step 4: Cập nhật checklist**

  Đánh dấu pass/fail theo bằng chứng cụ thể; nếu một tiêu chí chưa đạt, sửa tài liệu liên quan rồi chạy lại kiểm tra trước khi báo hoàn tất.

## Self-Review

- **Spec coverage:** FR-001–FR-060 được phân bổ qua Tasks 1–4; UI-001–UI-008 qua Task 5; SC-001–SC-012 phải được giữ trong tài liệu gốc và ánh xạ tới các module liên quan ở Task 6.
- **Step scan:** mỗi task tạo một nhóm tài liệu cùng miền sản phẩm và có bước kiểm tra độc lập; không tạo ứng dụng hoặc mã nguồn.
- **Traceability:** README là nguồn mục lục và FR mapping; mỗi module dùng ID cục bộ nhưng không thay FR gốc.
- **Review Focus:** capability thiếu, dependency/cycle, snapshot, quyền ngoài workspace, interruption/reconnect đều được gắn với task kiểm tra.
- **Proportion:** kế hoạch tập trung vào cấu trúc, nội dung và xác minh tài liệu; không sao chép lại toàn bộ acceptance criteria dự kiến.
- **Dependency note:** Task 2 cần Task 1; Task 3 cần Tasks 1–2; Task 4 cần Tasks 1 và 3; Task 5 cần Tasks 2–4; Task 6 cần Tasks 1–5.
