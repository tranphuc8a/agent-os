# Design: Phân rã đặc tả Agent OS theo module

**Ngày:** 2026-12-01
**Trạng thái:** Đã được người dùng duyệt
**Tài liệu gốc:** [docs/spec.md](../../spec.md)

## Ý định

Phân rã đặc tả sản phẩm Agent OS từ một tài liệu tổng quan thành bộ đặc tả module có thể dùng để lập kế hoạch triển khai và kiểm thử độc lập. Mục đích là làm rõ từng module làm gì, phối hợp với module khác ra sao, xử lý lỗi/trạng thái biên thế nào và khi nào được xem là đạt.

## Mục tiêu

- Mỗi module có ranh giới và phạm vi P0/P1/P2 rõ ràng.
- Mỗi yêu cầu chi tiết truy vết được về các FR hiện có trong spec gốc.
- Mỗi chức năng có tiêu chí nghiệm thu có thể kiểm thử; ưu tiên kịch bản Given/When/Then.
- Ghi rõ trạng thái, dữ liệu đầu vào/đầu ra ở mức sản phẩm, lỗi, quyền, điều kiện chờ và recovery liên quan.
- Giữ một mục lục tổng thể thể hiện module, mức ưu tiên, phụ thuộc và đường dẫn.
- Không buộc nhóm triển khai vào công nghệ, schema/API, cấu trúc code hoặc chiến lược triển khai cụ thể.

## Ngoài mục tiêu

- Viết lại product vision, phạm vi MVP hoặc quyết định nền tảng đã có trong `docs/spec.md`.
- Định nghĩa API, database schema, event payloads, workflow DSL hoặc kiến trúc triển khai.
- Thiết kế UI pixel-perfect hoặc chọn framework/thư viện.
- Viết kế hoạch sprint, task kỹ thuật hoặc mã nguồn.
- Nâng các mục P1/P2 thành điều kiện nghiệm thu MVP.

## Các cách tiếp cận đã cân nhắc

1. **Mở rộng `docs/spec.md`:** giữ tất cả trong một file. Ưu điểm là một nguồn đọc duy nhất; nhược điểm là tài liệu rất dài và khó làm việc theo module.
2. **Tách `docs/modules/*.md`:** giữ `docs/spec.md` làm đặc tả tổng quan, tạo tài liệu riêng cho từng module và một mục lục/ma trận truy vết. Ưu điểm là mỗi module dễ review, lập kế hoạch và kiểm thử độc lập; nhược điểm là phải duy trì liên kết và nhất quán giữa các file.
3. **Tạo một file `docs/spec-detail.md`:** tách phần chi tiết khỏi bản tổng quan nhưng vẫn gom tất cả module vào một tài liệu dài, giảm số file nhưng không tối ưu cho phát triển theo module.

**Đã chọn: cách 2 — `docs/modules/*.md`.** Người dùng đã chọn phương án này. Bộ đặc tả module sẽ là phần mở rộng, không thay thế các mục tiêu và yêu cầu cấp sản phẩm hiện hành.

## Cấu trúc dự kiến

- `docs/modules/README.md` — danh mục module, mức ưu tiên, phụ thuộc và ma trận truy vết FR.
- `docs/modules/01-runtime-manager.md` — phát hiện, đăng ký, kiểm tra runtime và capability.
- `docs/modules/02-agent-registry.md` — định nghĩa, vòng đời, cấu hình và template agent.
- `docs/modules/03-project-management.md` — workspace và cấu hình phạm vi project.
- `docs/modules/04-task-management.md` — task, dependency, assignee, Kanban và tiêu chí hoàn thành.
- `docs/modules/05-session-terminal.md` — session, output, trạng thái tiến trình và điều khiển tương tác.
- `docs/modules/06-collaboration-engine.md` — message, handoff, role và phối hợp agent.
- `docs/modules/07-workflow-orchestration.md` — definition, run, lập kế hoạch, dependency, pause/resume/retry.
- `docs/modules/08-observability.md` — timeline, trạng thái, logs, traces và tìm kiếm lịch sử.
- `docs/modules/09-permissions-approval.md` — quyền, giới hạn, approval và audit.
- `docs/modules/10-skills-tools.md` — skill/tool registry, phân quyền và vòng đời.
- `docs/modules/11-mcp-manager.md` — đăng ký MCP, khám phá capability và gán quyền.
- `docs/modules/12-usage-analytics.md` — usage provenance, báo cáo, ngân sách và cảnh báo.
- `docs/modules/13-memory-context.md` — knowledge, memory, lựa chọn context và nguồn gốc.
- `docs/modules/14-artifacts-files.md` — artifact, nguồn tạo, phiên bản và xung đột.
- `docs/modules/15-ui-experience.md` — điều hướng, màn hình, phản hồi trạng thái và khả năng sử dụng.
- `docs/modules/16-reliability-recovery.md` — lưu bền vững, lỗi, reconnect, restart và recovery.

Mỗi file module sẽ dùng cùng một cấu trúc:

1. Mục đích và giá trị người dùng.
2. Phạm vi và mức ưu tiên; phần không thuộc module.
3. Vai trò người dùng và module liên quan.
4. Điều kiện trước và luồng chính.
5. Yêu cầu chi tiết có ID module ổn định, mức ưu tiên và liên kết FR gốc.
6. Trạng thái, dữ liệu/đầu ra người dùng cần thấy và quy tắc xác thực.
7. Lỗi, tình huống biên, quyền và khả năng khôi phục.
8. Tiêu chí nghiệm thu theo Given/When/Then, gồm luồng thành công và thất bại.
9. Phụ thuộc và các câu hỏi còn để lại cho giai đoạn plan.

Mục lục tổng thể sẽ ghi FR nào được bao phủ ở module nào; FR cấp sản phẩm hiện tại được giữ nguyên. Nếu một yêu cầu cần tách nhỏ hoặc diễn giải thêm, yêu cầu module sẽ tham chiếu FR nguồn thay vì âm thầm thay đổi phạm vi.

## Nguyên tắc nghiệm thu

- Các tiêu chí kiểm thử hành vi quan sát được của người dùng, không yêu cầu một framework hoặc API cụ thể.
- Kịch bản bao gồm quyền hợp lệ/không hợp lệ, lỗi runtime, capability không hỗ trợ, kết nối gián đoạn và thao tác lặp khi phù hợp.
- Tiêu chí P0 là điều kiện cho MVP; tiêu chí P1/P2 được ghi riêng.
- Không dùng kết quả “thành công” nếu hệ thống không có bằng chứng; trạng thái chưa xác định phải được ghi nhận rõ.
- Mỗi module có ít nhất một tiêu chí cho luồng chính và các tiêu chí bổ sung cho edge cases thuộc phạm vi.

## Ràng buộc và các quyết định đã chốt

- Tài liệu dùng tiếng Việt, giữ nguyên thuật ngữ sản phẩm phổ biến như runtime, session, workflow, approval và artifact.
- `docs/spec.md` là nguồn gốc cho vision, scope, FR-001–FR-060, success criteria và giả định.
- Bản module detail không xóa hoặc đổi nghĩa âm thầm các FR đã được chốt.
- MVP local-first, single-user và multi-agent orchestration vẫn là trọng tâm.
- Tài liệu mô tả hành vi sản phẩm; quyết định kỹ thuật được để cho planning/design tiếp theo.

### Quyết định được người dùng xác nhận sau builder check

- **Quyền P0:** cho phép hoạt động trong workspace được cấp; yêu cầu approval với thao tác phá hủy hoặc vượt ra ngoài workspace.
- **Capability runtime P0:** yêu cầu các capability cốt lõi start/output/stop. Các điều khiển khác phụ thuộc runtime; nếu không hỗ trợ phải báo rõ và không giả lập thành công.
- **Dependency task:** không cho dependency cycle; task phụ thuộc bị chặn khi prerequisite lỗi/chưa đạt. Không cho hoàn tất task khi tiêu chí nghiệm thu chưa được xác minh.
- **Recovery:** tự resume các bước được xác định an toàn; các bước còn lại cần hỏi người dùng. Không tự báo hoàn tất khi không có bằng chứng.
- **Điều phối P0:** người dùng quyết định concurrency/retry và xác nhận từng lần chạy; không áp dụng mặc định cố định toàn hệ thống.
- **Ghi chú về dependency:** người dùng chọn bắt buộc xác minh tiêu chí nghiệm thu trước khi hoàn tất. Chu trình dependency bị từ chối và prerequisite lỗi làm task phụ thuộc bị chặn là cách diễn giải mặc định của FR-018/FR-025; có thể điều chỉnh trong planning nếu product owner muốn semantics khác.

## Để người lập kế hoạch quyết định

- Chi tiết API, schema, event contract, storage, runtime adapters và cơ chế cách ly.
- Thứ tự triển khai module bên trong các vertical slice P0.
- Các giới hạn cụ thể phụ thuộc khả năng đo được của runtime và máy mục tiêu.
- Cách xử lý hoặc migrate nếu một FR cấp hệ thống cần thay đổi trong quá trình làm rõ.

## Tiêu chí hoàn thành tài liệu

- Mục lục có liên kết tới toàn bộ module trong phạm vi đã thống nhất.
- Mỗi FR gốc được ánh xạ ít nhất một lần hoặc được ghi rõ là cross-cutting.
- Mỗi module có yêu cầu chi tiết, phụ thuộc, trạng thái/lỗi liên quan và tiêu chí nghiệm thu.
- Checklist chất lượng module được hoàn thành; không còn placeholder hoặc tiêu chí mơ hồ chưa được ghi chú.
- Từng module áp dụng nhất quán các quyết định về quyền, capability runtime, dependency, recovery và điều phối nêu trên.
