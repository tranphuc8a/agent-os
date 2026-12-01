# Personal AI Agent OS — Product Specification

**Status:** Draft for product and implementation planning
**Version:** 1.0
**Updated:** 2026-12-01
**Language:** Vietnamese

## 1. Tóm tắt sản phẩm

Personal AI Agent OS là một ứng dụng local-first giúp một người dùng quản lý các AI agent chạy trên máy tính cá nhân, tổ chức công việc thành project và task, điều phối nhiều agent cùng thực hiện mục tiêu, theo dõi tiến độ theo thời gian thực và kiểm soát các hành động có ảnh hưởng đến workspace.

Sản phẩm không chỉ khởi chạy nhiều CLI riêng lẻ. Giá trị cốt lõi là cho người dùng một nơi thống nhất để:

1. Khai báo agent theo vai trò và năng lực.
2. Giao mục tiêu, chia việc và theo dõi trách nhiệm.
3. Phối hợp agent tuần tự, song song hoặc theo kế hoạch linh hoạt.
4. Quan sát thông điệp, trạng thái, đầu ra và lỗi trong cùng một lần thực thi.
5. Tạm dừng, tiếp tục, điều chỉnh hoặc chấm dứt công việc.
6. Xem lại lịch sử, tệp đầu ra, mức sử dụng và quyết định đã phê duyệt.

**Nguyên tắc sản phẩm:** người dùng vẫn là người quyết định; agent chỉ hoạt động trong phạm vi quyền và giới hạn đã được cấu hình.

## 2. Vấn đề và mục tiêu

### 2.1. Vấn đề

Người dùng hiện thường phải chuyển đổi giữa nhiều CLI, cửa sổ terminal, công cụ quản lý công việc và lịch sử hội thoại. Khi nhiều agent cùng tham gia, họ khó trả lời các câu hỏi:

- Agent nào đang làm việc gì và chịu trách nhiệm phần nào?
- Công việc đang chạy, chờ, bị chặn hay đã thất bại?
- Một agent đã bàn giao thông tin gì cho agent khác?
- Thay đổi nào được tạo ra, bởi ai, trong lần chạy nào?
- Có hành động nào đang chờ người dùng phê duyệt?
- Kết quả cuối cùng có đáp ứng tiêu chí nghiệm thu hay không?

### 2.2. Mục tiêu

- **G1 — Tập trung quản lý:** quản lý runtime, agent, project, task, session và lần chạy tại một nơi.
- **G2 — Cộng tác có thể quan sát:** người dùng hiểu được luồng điều phối, trao đổi và bàn giao giữa các agent.
- **G3 — Kiểm soát được:** người dùng có thể đặt giới hạn, phê duyệt hành động nhạy cảm và dừng tiến trình.
- **G4 — Khôi phục được:** trạng thái và lịch sử quan trọng vẫn có thể xem sau khi ứng dụng hoặc tiến trình agent bị gián đoạn.
- **G5 — Mở rộng được:** có thể bổ sung runtime, skill, tool và tích hợp mà không buộc mọi runtime phải có cùng khả năng.

### 2.3. Không phải mục tiêu

- Thay thế sản phẩm hoặc giao diện chính thức của từng nhà cung cấp AI.
- Đảm bảo mọi runtime cung cấp cùng loại dữ liệu, khả năng hoặc độ chính xác usage.
- Tự động triển khai lên môi trường production trong MVP.
- Cung cấp dịch vụ cloud multi-tenant hoặc cộng tác nhiều người dùng trong MVP.
- Tự quyết định thay người dùng đối với thao tác rủi ro cao.
- Xây dựng marketplace công khai trong MVP.

## 3. Người dùng và nguyên tắc thiết kế

### 3.1. Người dùng chính

**Người phát triển phần mềm cá nhân**

- Có một hoặc nhiều repository trên máy tính.
- Dùng nhiều AI CLI hoặc agent cho nghiên cứu, thiết kế, lập trình, review và kiểm thử.
- Muốn giao mục tiêu ở mức cao nhưng vẫn quan sát và can thiệp được.

**Người điều phối công việc**

- Muốn chia một mục tiêu thành task có phụ thuộc và người chịu trách nhiệm.
- Cần biết trạng thái, trở ngại, tiến độ và kết quả của từng nhánh công việc.

Hai vai trò trên có thể là cùng một người. Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.

### 3.2. Nguyên tắc thiết kế

1. **Agent-agnostic:** agent là cấu hình vai trò; runtime là phương tiện thực thi và có thể thay thế.
2. **Local-first:** project, cấu hình và lịch sử được quản lý cục bộ; mọi kết nối ra ngoài phải thể hiện rõ.
3. **Human-in-the-loop:** quyền dừng, phê duyệt và điều chỉnh luôn có thể truy cập.
4. **Observable by default:** trạng thái, thông điệp, sự kiện và bàn giao có thể xem lại.
5. **Explicit capability:** không giả định runtime hỗ trợ một tính năng nếu chưa xác minh.
6. **Durable execution:** tiến trình quan trọng có trạng thái được lưu và có thể khôi phục.
7. **Bounded autonomy:** agent chỉ được sử dụng tài nguyên, công cụ và thư mục được cho phép.

## 4. Phạm vi

### 4.1. P0 — MVP bắt buộc

- Ứng dụng local-first cho một người dùng.
- Đăng ký, phát hiện và kiểm tra runtime; hỗ trợ ban đầu cho Claude Code CLI và Gemini CLI khi chúng có mặt trên máy.
- Quản lý agent profile, quyền, cấu hình và session.
- Project và task có trạng thái, ưu tiên, phụ thuộc, tiêu chí nghiệm thu và artifact liên quan.
- Chạy một mục tiêu qua nhiều agent theo thứ tự hoặc song song.
- Agent giao tiếp và bàn giao kết quả có liên kết với task và lần chạy.
- Theo dõi trạng thái thực tế trên một màn hình điều phối/canvas.
- Pause, resume, stop; xử lý lỗi và chờ người dùng.
- Lưu lịch sử lần chạy, sự kiện, trạng thái task và artifact metadata.
- Quyền hạn cho runtime/tool, phê duyệt hành động rủi ro và ghi nhận audit.
- Báo cáo cuối lần chạy, gồm kết quả, task, artifact, lỗi và usage nếu có.

### 4.2. P1 — Mở rộng sau MVP

- Skills và tool registry có thể gán theo agent, project hoặc workflow.
- Kết nối MCP server và phân quyền tool theo agent.
- Thống kê token/chi phí, ngân sách và cảnh báo.
- Knowledge base, memory theo phạm vi và context handoff có nguồn.
- Quản lý artifact có phiên bản, xem trước và diff.
- Workflow editor trực quan để lưu và tái sử dụng quy trình.
- Traces, metrics và tìm kiếm lịch sử nâng cao.

### 4.3. P2 — Nâng cao

- Agent/workflow template library và chia sẻ.
- Model routing, đánh giá agent và báo cáo chất lượng.
- Dynamic agent spawning.
- Tách biệt workspace theo Git worktree hoặc sandbox nâng cao.
- Truy cập từ xa, nhiều người dùng và đồng bộ giữa thiết bị.
- Tích hợp triển khai và hành động vận hành nâng cao.

### 4.4. Ngoài phạm vi MVP

- Chạy agent trên cloud do sản phẩm quản lý.
- Tự động push, tạo pull request, deploy hoặc gửi yêu cầu ra dịch vụ bên ngoài mà không có quyền/phê duyệt tường minh.
- Chia sẻ project hoặc dữ liệu giữa nhiều tài khoản.
- Cam kết đo chính xác token hoặc chi phí khi runtime không cung cấp số liệu chính thức.
- Đồng nhất tất cả đặc tính riêng của runtime vào một giao thức giả định.

## 5. Thuật ngữ

| Thuật ngữ | Định nghĩa |
|---|---|
| Provider | Nhà cung cấp model hoặc hệ sinh thái AI. |
| Runtime | Công cụ/CLI thực thi agent trên máy người dùng. |
| Capability | Khả năng đã xác minh hoặc được khai báo của runtime. |
| Agent | Cấu hình vai trò, chỉ dẫn, quyền và năng lực dùng để thực hiện công việc. |
| Skill | Tập hướng dẫn hoặc kiến thức bổ sung có thể gán cho agent. |
| Tool | Hành động có thể gọi để tương tác với hệ thống hoặc dịch vụ. |
| Project | Phạm vi làm việc gắn với một workspace và các tài nguyên liên quan. |
| Task | Đơn vị công việc có người chịu trách nhiệm và điều kiện hoàn thành. |
| Session | Phiên tương tác của một agent với runtime. |
| Workflow | Định nghĩa các bước, phụ thuộc, điều kiện và điểm phê duyệt. |
| Run | Một lần thực thi task hoặc workflow. |
| Event | Bản ghi bất biến về thay đổi trạng thái hoặc hoạt động đáng chú ý. |
| Message | Nội dung trao đổi giữa các agent hoặc giữa người dùng và agent. |
| Handoff | Gói bàn giao có cấu trúc giữa các agent hoặc task. |
| Artifact | Tệp hoặc kết quả được tạo, sửa hoặc tham chiếu trong quá trình làm việc. |
| Approval | Quyết định của người dùng đối với một hành động đang chờ. |

Agent không đồng nghĩa với runtime. Nhiều agent có thể dùng cùng một runtime với cấu hình khác nhau; một agent chỉ được dùng capability mà runtime tương ứng thực sự hỗ trợ.

## 6. Luồng người dùng chính

### US-01 — Đăng ký runtime và kiểm tra khả năng

**Là** người dùng, **tôi muốn** ứng dụng phát hiện runtime đã cài đặt và cho biết trạng thái/capability của chúng, **để** biết agent nào có thể chạy trên máy.

**Kịch bản nghiệm thu**

1. Khi mở trang Runtime, ứng dụng liệt kê runtime đã phát hiện, phiên bản (nếu đọc được), đường dẫn và trạng thái sẵn sàng.
2. Khi runtime không có hoặc không chạy được, ứng dụng hiển thị trạng thái lỗi cùng nguyên nhân có thể hành động; không giả định runtime sẵn sàng.
3. Người dùng có thể thêm runtime thủ công và chạy kiểm tra lại.
4. Capability không hỗ trợ được đánh dấu rõ, không xuất hiện như tính năng đã sẵn sàng.

### US-02 — Tạo agent theo vai trò

**Là** người dùng, **tôi muốn** tạo agent từ template hoặc cấu hình riêng, **để** tái sử dụng vai trò và quyền cho các công việc tương tự.

**Kịch bản nghiệm thu**

1. Người dùng có thể đặt tên, mô tả, runtime, model tùy chọn, chỉ dẫn, skill, tool và giới hạn cho agent.
2. Trước khi lưu, ứng dụng xác thực trường bắt buộc và thông báo lỗi tại trường cần sửa.
3. Agent chỉ có thể chọn capability tương thích với runtime đã chọn.
4. Người dùng có thể sửa, sao chép, bật/tắt và xóa agent; lịch sử run cũ vẫn giữ thông tin cấu hình đã dùng.

### US-03 — Tổ chức project và task

**Là** người dùng, **tôi muốn** gom công việc theo project và quản lý task trên bảng trạng thái, **để** thấy rõ phạm vi, phụ thuộc và tiêu chí hoàn thành.

**Kịch bản nghiệm thu**

1. Task có tiêu đề, mô tả, trạng thái, ưu tiên và project; tiêu chí nghiệm thu, người phụ trách, thời hạn và phụ thuộc là tùy chọn.
2. Người dùng có thể tạo, sửa, sắp xếp, tìm và chuyển trạng thái task.
3. Task phụ thuộc chưa hoàn tất được hiển thị là bị chặn; không được đánh dấu hoàn tất một cách âm thầm.
4. Người dùng có thể xem session, run, message và artifact liên quan từ trang task.

### US-04 — Giao mục tiêu cho nhiều agent

**Là** người dùng, **tôi muốn** giao một mục tiêu và để hệ thống tạo kế hoạch công việc, **để** nhiều agent có thể phối hợp mà không cần tôi tự vận hành từng terminal.

**Kịch bản nghiệm thu**

1. Người dùng chọn project, mục tiêu và chính sách chạy; hệ thống hiển thị kế hoạch/task dự kiến trước khi thực thi khi cần phê duyệt.
2. Mỗi task được gán một owner; contributor và reviewer được thể hiện riêng nếu có.
3. Các task không phụ thuộc có thể chạy song song trong giới hạn người dùng đặt; task phụ thuộc chỉ bắt đầu khi điều kiện phụ thuộc thỏa mãn.
4. Mỗi agent nhận context liên quan đến task thay vì toàn bộ lịch sử project.
5. Người dùng có thể xem vì sao một agent/task được chọn hoặc đang chờ.

### US-05 — Theo dõi trao đổi và bàn giao

**Là** người dùng, **tôi muốn** xem agent đã yêu cầu, trả lời và bàn giao gì, **để** hiểu luồng phối hợp và lần theo nguồn gốc kết quả.

**Kịch bản nghiệm thu**

1. Mỗi message hiển thị người gửi, người nhận, loại, thời điểm, task/run liên quan và trạng thái.
2. Handoff có tối thiểu phần tóm tắt, kết quả, artifact tham chiếu, vấn đề còn mở và bước tiếp theo.
3. Người dùng có thể mở một message từ node, agent hoặc task liên quan và quay lại ngữ cảnh đó.
4. Thông điệp chưa gửi, gửi lỗi hoặc chưa được nhận phải phân biệt với thông điệp đã bàn giao thành công.

### US-06 — Can thiệp vào lần chạy

**Là** người dùng, **tôi muốn** pause, resume, stop, retry hoặc gửi chỉ dẫn bổ sung, **để** kiểm soát công việc đang chạy.

**Kịch bản nghiệm thu**

1. Lần chạy hiển thị trạng thái và thời điểm cập nhật gần nhất.
2. Pause ngăn bắt đầu công việc mới sau khi trạng thái pause được xác nhận; công việc đang chạy được báo rõ nếu chưa thể dừng an toàn ngay.
3. Resume tiếp tục từ trạng thái đã lưu và không tạo lại thao tác đã hoàn tất ngoài ý muốn.
4. Stop hiển thị kết quả dừng, tiến trình còn sống (nếu có) và cho phép người dùng xác nhận trạng thái cuối.
5. Retry tạo lần thử mới có tham chiếu lần thử trước và nguyên nhân retry; không xóa lịch sử.
6. Chỉ dẫn người dùng được lưu như message gắn với run/agent.

### US-07 — Phê duyệt hành động

**Là** người dùng, **tôi muốn** xem thông tin và quyết định cho hành động cần quyền cao, **để** agent không tự thực hiện vượt quá phạm vi cho phép.

**Kịch bản nghiệm thu**

1. Yêu cầu approval nêu agent, hành động, mục tiêu/tài nguyên liên quan, lý do và hậu quả đã biết.
2. Khi đang chờ, workflow không tiếp tục qua điểm kiểm soát đó.
3. Người dùng có thể approve hoặc deny; quyết định, người quyết định và thời gian được lưu.
4. Quyền có thể giới hạn theo agent, project, loại hành động và phạm vi tài nguyên.
5. Khi quyền không đủ hoặc trạng thái không rõ, hành động bị chặn hoặc chuyển sang chờ quyết định; không tự coi là được phép.

### US-08 — Xem kết quả và usage

**Là** người dùng, **tôi muốn** xem báo cáo tổng kết cùng artifact, lỗi và mức sử dụng, **để** đánh giá kết quả và quyết định bước tiếp theo.

**Kịch bản nghiệm thu**

1. Báo cáo nêu mục tiêu, trạng thái hoàn thành, task, agent tham gia, artifact, lỗi/cảnh báo và các tiêu chí chưa đạt.
2. Token/chi phí được gắn nhãn `reported`, `estimated` hoặc `unavailable`.
3. Khi nguồn số liệu không chính xác hoặc không có, giao diện không trình bày con số như số liệu chính thức.
4. Người dùng có thể mở từng artifact và lần theo project/task/run/agent đã tạo ra nó.

### US-09 — Khôi phục sau gián đoạn

**Là** người dùng, **tôi muốn** xem trạng thái gần nhất sau khi ứng dụng khởi động lại, **để** biết việc nào đã xong và việc nào cần tiếp tục hoặc xử lý.

**Kịch bản nghiệm thu**

1. Project, agent, task, cấu hình workflow, trạng thái run và lịch sử event đã được xác nhận lưu vẫn có thể truy cập sau khi khởi động lại.
2. Run đang hoạt động trước khi ứng dụng dừng được khôi phục thành trạng thái chính xác nhất có thể xác minh; nếu không thể nối lại runtime, ứng dụng báo trạng thái không xác định hoặc cần can thiệp.
3. Hệ thống không tuyên bố một task đã hoàn tất nếu không có bằng chứng hoàn tất được lưu.
4. Tái kết nối không tạo bản ghi event hoặc message trùng lặp mà không được đánh dấu.

## 7. Yêu cầu chức năng

Các yêu cầu được chia theo ưu tiên. P0 là điều kiện MVP; P1/P2 không bắt buộc cho nghiệm thu MVP.

### 7.1. Runtime và session

- **FR-001 (P0):** Hệ thống phải cho phép phát hiện hoặc đăng ký runtime thủ công và hiển thị trạng thái sẵn sàng, phiên bản/đường dẫn nếu có thể đọc.
- **FR-002 (P0):** Hệ thống phải xác minh capability cho từng runtime; capability chưa xác minh phải được thể hiện là chưa biết.
- **FR-003 (P0):** MVP phải tích hợp được Claude Code CLI và Gemini CLI khi người dùng đã cài đặt và cấu hình chúng hợp lệ.
- **FR-004 (P0):** Người dùng phải có thể tạo, xem, tiếp tục khi runtime hỗ trợ, kết thúc, đổi tên và lưu trữ session.
- **FR-005 (P0):** Mỗi session phải liên kết được với agent, project và task nếu có.
- **FR-006 (P0):** Session phải hiển thị trạng thái, hoạt động gần nhất, output, lỗi và runtime tương ứng.
- **FR-007 (P0):** Hệ thống phải hiển thị khác biệt giữa trạng thái session và trạng thái agent/task/run.
- **FR-008 (P1):** Session có thể hỗ trợ fork, pause/resume runtime hoặc tính năng đặc thù khác khi adapter xác nhận hỗ trợ.

### 7.2. Agent và năng lực

- **FR-009 (P0):** Người dùng phải có thể tạo, chỉnh sửa, sao chép, bật/tắt và xóa agent.
- **FR-010 (P0):** Agent phải có tên, vai trò/mô tả, runtime và chỉ dẫn; model, skill, tool, quyền, workspace mặc định, giới hạn và định dạng đầu ra có thể cấu hình.
- **FR-011 (P0):** Hệ thống phải lưu snapshot cấu hình agent dùng ở mỗi run để việc sửa agent sau đó không làm thay đổi lịch sử.
- **FR-012 (P0):** Hệ thống phải từ chối hoặc cảnh báo cấu hình dùng capability không được runtime hỗ trợ.
- **FR-013 (P1):** Hệ thống nên cung cấp template cho Orchestrator, Architect, Researcher, Developer, Reviewer, Tester, Project Manager và Documenter.
- **FR-014 (P1):** Agent phải có thể nhận skill và tool theo quyền được cấp; người dùng có thể xem nguồn cấu hình được áp dụng.

### 7.3. Project, task và artifact

- **FR-015 (P0):** Người dùng phải có thể tạo, sửa, lưu trữ và tìm project.
- **FR-016 (P0):** Project phải có workspace path hoặc phạm vi làm việc tương đương, metadata và liên kết tới task, agent, workflow, session, run và artifact.
- **FR-017 (P0):** Người dùng phải có thể tạo và quản lý task với trạng thái, ưu tiên, phụ thuộc và tiêu chí nghiệm thu.
- **FR-018 (P0):** Hệ thống phải ngăn hoặc cảnh báo chuyển task sang hoàn thành khi phụ thuộc bắt buộc chưa hoàn thành.
- **FR-019 (P0):** Mỗi task có thể có một owner và nhiều contributor/reviewer; vai trò của từng agent phải hiển thị.
- **FR-020 (P0):** Artifact phải liên kết với project và tối thiểu một ngữ cảnh tạo ra nó (task, session hoặc run) khi ngữ cảnh đó có tồn tại.
- **FR-021 (P1):** Artifact nên có lịch sử phiên bản, checksum, xem trước và so sánh thay đổi.
- **FR-022 (P1):** Hệ thống nên hỗ trợ cách ly thay đổi của agent để giảm xung đột khi nhiều agent sửa cùng project.

### 7.4. Điều phối và cộng tác

- **FR-023 (P0):** Hệ thống phải cho phép một run điều phối nhiều agent trên cùng một mục tiêu.
- **FR-024 (P0):** Điều phối phải hỗ trợ bước tuần tự và nhánh song song có giới hạn đồng thời cấu hình được.
- **FR-025 (P0):** Task có dependency chỉ được chạy khi dependency thỏa mãn; dependency lỗi hoặc bị chặn phải hiển thị nguyên nhân.
- **FR-026 (P0):** Hệ thống phải lưu kế hoạch, phân công, trạng thái, kết quả và thay đổi kế hoạch trong suốt run.
- **FR-027 (P0):** Agent phải có thể gửi request, question, response, report, handoff và error message gắn với task/run.
- **FR-028 (P0):** Mỗi message phải có định danh ổn định, người gửi/người nhận, thời điểm, loại và trạng thái gửi/nhận.
- **FR-029 (P0):** Handoff phải truyền phần tóm tắt, artifact, quyết định, vấn đề còn mở và next action khi có dữ liệu tương ứng.
- **FR-030 (P0):** Hệ thống phải phân biệt workflow definition, run và snapshot cấu hình của run.
- **FR-031 (P0):** Thay đổi definition không được âm thầm thay đổi run đã bắt đầu.
- **FR-032 (P1):** Người dùng nên có thể thiết kế và lưu workflow bằng canvas trực quan với node, edge, điều kiện và cấu hình node.
- **FR-033 (P1):** Dynamic orchestration nên có thể tạo task/agent tham gia trong lúc chạy; các thay đổi phải được ghi lại và hiển thị trên canvas.

### 7.5. Trạng thái, quan sát và can thiệp

- **FR-034 (P0):** Giao diện điều phối phải cập nhật trạng thái node/agent/task/run theo event thực tế, không suy luận chỉ từ nội dung terminal.
- **FR-035 (P0):** Trạng thái tối thiểu gồm pending, running, waiting, blocked, failed, completed, cancelled và awaiting approval khi phù hợp.
- **FR-036 (P0):** Người dùng phải có thể xem timeline event, message, tool action, lỗi và artifact trong một run.
- **FR-037 (P0):** Người dùng phải có thể pause, resume và stop run; retry một bước lỗi phải tạo lịch sử thử lại có liên kết.
- **FR-038 (P0):** Hệ thống phải cho phép gửi chỉ dẫn bổ sung tới agent/run đang hoạt động khi runtime hỗ trợ; nếu không, phải nêu giới hạn.
- **FR-039 (P0):** Người dùng phải có thể xem trạng thái từng agent và mở session liên quan từ canvas/timeline.
- **FR-040 (P1):** Người dùng nên có thể tìm kiếm, lọc và xem lại các run, event, task và session đã lưu.

### 7.6. Quyền, phê duyệt và giới hạn

- **FR-041 (P0):** Người dùng phải có thể xác định workspace và phạm vi tài nguyên mà agent được phép truy cập.
- **FR-042 (P0):** Mọi tool/action phải có quyền được xác định trước khi thực thi; hệ thống không được mở rộng quyền ngầm.
- **FR-043 (P0):** Hành động được phân loại cần phê duyệt phải dừng ở approval checkpoint cho tới khi người dùng quyết định.
- **FR-044 (P0):** Người dùng có thể từ chối yêu cầu; việc từ chối phải truyền thành trạng thái/message nhìn thấy được cho workflow.
- **FR-045 (P0):** Hệ thống phải hỗ trợ giới hạn thời gian, số lần retry và số agent chạy đồng thời cho mỗi run.
- **FR-046 (P0):** Hệ thống phải ghi audit record cho phê duyệt, từ chối, thay đổi quyền và hành động có tác động.
- **FR-047 (P1):** Quyền nên cấu hình được theo agent, project, loại hành động và phạm vi tài nguyên.
- **FR-048 (P1):** Hệ thống nên hỗ trợ các mức tự chủ định sẵn, nhưng phải cho người dùng thấy quyền thực tế được cấp thay vì chỉ nhãn mức.

### 7.7. Usage, bộ nhớ và tích hợp

- **FR-049 (P0):** Hệ thống phải ghi nhận usage nếu runtime/provider cung cấp; nguồn và độ tin cậy của mỗi giá trị phải hiển thị.
- **FR-050 (P0):** Hệ thống phải biểu diễn trạng thái usage là reported, estimated hoặc unavailable; không gộp các loại thành một số liệu không phân biệt.
- **FR-051 (P1):** Người dùng nên có thể xem usage theo thời gian, provider, runtime, model, agent, session, task, project và run.
- **FR-052 (P1):** Người dùng nên có thể đặt ngân sách và ngưỡng cảnh báo ở cấp project, run hoặc agent.
- **FR-053 (P1):** Người dùng nên có thể quản lý skill, tool và MCP server, kiểm tra trạng thái kết nối và gán quyền truy cập.
- **FR-054 (P1):** Hệ thống nên hỗ trợ memory theo phạm vi global, project, agent, workflow, task và session, kèm nguồn gốc.
- **FR-055 (P1):** Context agent nhận nên có thể giới hạn theo task và ngân sách; người dùng có thể xem các nguồn được đưa vào.

### 7.8. Lưu trữ và lỗi

- **FR-056 (P0):** Hệ thống phải lưu bền vững cấu hình, trạng thái task/run, approval và event quan trọng sau khi xác nhận thao tác thành công.
- **FR-057 (P0):** Hệ thống phải phân trang hoặc giới hạn tải đối với lịch sử lớn; không tải toàn bộ output không giới hạn vào màn hình.
- **FR-058 (P0):** Lỗi runtime, tool, storage hoặc kết nối phải hiển thị với trạng thái, thời điểm, ngữ cảnh liên quan và hành động tiếp theo nếu biết.
- **FR-059 (P0):** Hệ thống phải phân biệt lỗi có thể retry, lỗi cần người dùng xử lý và lỗi kết thúc run.
- **FR-060 (P0):** Khi mất kết nối realtime, giao diện phải cho biết kết nối bị gián đoạn và đồng bộ lại trạng thái khi kết nối phục hồi.

## 8. Mô hình trạng thái

### 8.1. Trạng thái run

Run có thể ở các trạng thái:

- **Queued:** đã nhận yêu cầu, chưa bắt đầu.
- **Planning:** đang lập hoặc cập nhật kế hoạch.
- **Running:** có ít nhất một bước đang thực thi.
- **Waiting:** chờ agent, dịch vụ hoặc điều kiện bên ngoài.
- **Awaiting approval:** chờ quyết định của người dùng.
- **Blocked:** không thể tiếp tục do dependency, quyền hoặc lỗi cần xử lý.
- **Paused:** người dùng hoặc chính sách đã tạm dừng.
- **Completed:** mọi bước bắt buộc hoàn tất.
- **Failed:** run kết thúc do lỗi không thể tiếp tục.
- **Cancelled:** người dùng đã yêu cầu dừng và hệ thống xác nhận kết thúc.

### 8.2. Nguyên tắc chuyển trạng thái

- Trạng thái agent, session, task, node và run là các khái niệm riêng.
- Mỗi thay đổi trạng thái phải có thời điểm và nguồn phát sinh.
- Terminal state không được tự đổi thành trạng thái khác; retry tạo attempt mới hoặc trạng thái thử lại có lịch sử.
- Nếu không xác minh được tiến trình sau restart, trạng thái phải biểu thị không xác định/cần xử lý, không được đánh dấu completed.
- Giao diện phải phân biệt trạng thái chờ với trạng thái chạy.

## 9. Yêu cầu giao diện và tương tác

- **UI-001:** Điều hướng chính phải giúp người dùng tới được Overview, Projects, Tasks, Agents, Sessions, Runs, Skills/Tools, Usage và Settings.
- **UI-002:** Mỗi run phải có một trang tổng quan thể hiện mục tiêu, trạng thái, tiến độ, agent/task, timeline và hành động khả dụng.
- **UI-003:** Canvas/timeline phải làm rõ quan hệ giữa agent, task, message và trạng thái; không phụ thuộc màu sắc đơn thuần để truyền trạng thái.
- **UI-004:** Trạng thái lỗi, chờ approval, mất kết nối và usage ước tính phải có nhãn văn bản rõ.
- **UI-005:** Các thao tác phá hủy hoặc có tác động cao phải cho biết đối tượng và hậu quả trước khi xác nhận.
- **UI-006:** Giao diện phải hỗ trợ tìm kiếm/lọc lịch sử và điều hướng tới ngữ cảnh liên quan.
- **UI-007:** Thay đổi giao diện lạc quan phải được rollback hoặc thông báo lỗi nếu thao tác lưu thất bại.
- **UI-008:** Giao diện phải hỗ trợ chế độ sáng/tối hoặc tôn trọng cấu hình hệ điều hành khi khả thi; đây không phải điều kiện chặn MVP.

## 10. Dữ liệu và lưu giữ

### 10.1. Thực thể sản phẩm

| Thực thể | Thông tin cốt lõi |
|---|---|
| Runtime | Tên, trạng thái, phiên bản/đường dẫn nếu có, capabilities và thời điểm kiểm tra. |
| Agent | Vai trò, runtime, cấu hình, quyền và phiên bản. |
| Project | Metadata, workspace, settings và tài nguyên liên quan. |
| Task | Mô tả, trạng thái, ưu tiên, owner, dependency và tiêu chí nghiệm thu. |
| Session | Agent, runtime, project/task liên quan, trạng thái và lịch sử. |
| Workflow | Định nghĩa, phiên bản và cấu hình. |
| Run | Snapshot, trạng thái, thời gian bắt đầu/kết thúc, kết quả và liên kết. |
| Node/Task attempt | Bước, agent, trạng thái, lần thử, input/output tham chiếu. |
| Message/Handoff | Người gửi/nhận, loại, payload, correlation và trạng thái. |
| Event | Loại, thời điểm, nguồn, thực thể liên quan và định danh để truy vết. |
| Approval | Hành động yêu cầu, phạm vi, quyết định, người quyết định và thời điểm. |
| Artifact | Vị trí, mô tả, checksum/phiên bản nếu có và nguồn tạo. |
| Usage record | Giá trị, đơn vị, nguồn và nhãn độ tin cậy. |
| Audit record | Chủ thể, hành động, đối tượng, quyết định và kết quả. |

### 10.2. Nguyên tắc dữ liệu

- Mỗi thực thể cần có định danh ổn định và thời điểm tạo/cập nhật phù hợp.
- Run phải giữ snapshot của workflow và cấu hình agent đã sử dụng.
- Event và audit history phải có tính append-only ở góc độ sản phẩm; sửa/xóa dữ liệu không được làm mất lịch sử quan trọng mà không có hành động minh bạch.
- Thông tin nhạy cảm phải được che khỏi log và không được hiển thị lại dưới dạng plaintext không cần thiết.
- Nội dung output lớn có thể được giữ riêng với metadata; giao diện phải báo khi nội dung bị cắt hoặc không còn khả dụng.
- Người dùng phải có thể biết dữ liệu nào chỉ lưu cục bộ và dữ liệu nào được gửi tới runtime/provider ngoài ứng dụng.

## 11. Yêu cầu phi chức năng và tiêu chí thành công

Các ngưỡng dưới đây là mục tiêu nghiệm thu MVP trên máy đáp ứng điều kiện chạy runtime được hỗ trợ; không bao gồm thời gian phản hồi của model hoặc dịch vụ bên ngoài.

| ID | Tiêu chí thành công | Cách xác minh |
|---|---|---|
| SC-001 | Người dùng có thể phát hiện/đăng ký runtime, tạo agent, tạo project và bắt đầu một run nhiều agent mà không phải thao tác trực tiếp với hơn 3 màn hình cấu hình chính. | Kiểm thử usability theo kịch bản MVP. |
| SC-002 | Ít nhất 90% người tham gia thử nghiệm xác định đúng agent đang chạy, đang chờ hoặc thất bại từ màn hình run mà không cần đọc terminal output thô. | Kiểm thử nhiệm vụ và ghi nhận tỷ lệ đúng. |
| SC-003 | Với sự kiện nội bộ đã được nhận, 95% cập nhật trạng thái hiển thị cho người dùng trong vòng 1 giây trên máy thử nghiệm mục tiêu. | Đo từ lúc event được tiếp nhận đến lúc UI hiển thị. |
| SC-004 | Thao tác điều hướng và cập nhật metadata cục bộ thông thường có p95 dưới 300 ms, không tính khởi chạy runtime hoặc truy vấn mạng ngoài. | Đo trong bộ kiểm thử hiệu năng MVP. |
| SC-005 | Người dùng có thể pause/stop run và thấy xác nhận trạng thái trong vòng 2 giây ở 95% trường hợp có thể kiểm soát từ ứng dụng; trường hợp runtime không đáp ứng phải hiển thị rõ ngoại lệ. | Kiểm thử với runtime hỗ trợ điều khiển. |
| SC-006 | Sau khi ứng dụng bị đóng bất thường, 100% cấu hình và trạng thái đã xác nhận lưu vẫn truy cập được; run không thể khôi phục được đánh dấu cần xử lý thay vì báo thành công. | Thử nghiệm đóng/khởi động lại và đối chiếu lịch sử. |
| SC-007 | Một run với ít nhất 5 agent và 10 task có phụ thuộc có thể biểu diễn chính xác trạng thái và dependency, trong đó các task không phụ thuộc chạy đồng thời theo giới hạn đã đặt. | Kiểm thử tích hợp theo kịch bản. |
| SC-008 | Tất cả approval, denial và thay đổi quyền trong kiểm thử đều có audit record gồm chủ thể, hành động, đối tượng và thời điểm. | Đối chiếu thao tác với audit history. |
| SC-009 | 100% số liệu usage hiển thị trong kiểm thử có nhãn nguồn `reported`, `estimated` hoặc `unavailable`. | Kiểm thử dữ liệu và giao diện. |
| SC-010 | Với thao tác bị chặn do quyền, người dùng được thông báo agent, hành động và phạm vi bị từ chối; không có hành động đó được thực thi. | Kiểm thử quyền và đối chiếu audit/runtime. |
| SC-011 | Sau khi kết nối realtime được khôi phục, UI đồng bộ lại trạng thái mới nhất và không hiển thị trùng event có cùng định danh. | Kiểm thử ngắt/kết nối lại. |
| SC-012 | Người dùng hoàn thành kịch bản MVP đầu cuối và có thể truy vết mọi artifact trong báo cáo cuối tới ít nhất một task hoặc run. | Kiểm thử nghiệm thu end-to-end. |

### 11.1. Mục tiêu chất lượng

- **Tính tin cậy:** trạng thái hiển thị phải bắt nguồn từ event/trạng thái đã quan sát; khi không chắc chắn, phải nói rõ.
- **Tính riêng tư:** người dùng được thông báo phạm vi dữ liệu local và dữ liệu gửi đến runtime/provider.
- **Tính mở rộng:** runtime thiếu capability vẫn có thể được đăng ký nhưng tính năng không hỗ trợ phải bị vô hiệu hóa hoặc giải thích.
- **Tính dễ sử dụng:** lỗi và yêu cầu hành động cần nêu nguyên nhân, đối tượng liên quan và bước tiếp theo.
- **Tính toàn vẹn:** retry, reconnect và recovery không làm mất lịch sử hoặc tạo thành công giả.

## 12. Ràng buộc và giả định

### 12.1. Giả định dùng cho bản đặc tả

1. Sản phẩm trước tiên phục vụ một người dùng trên máy cá nhân; chế độ cộng tác nhiều tài khoản chưa thuộc MVP.
2. Dữ liệu sản phẩm được lưu cục bộ. Việc gọi model hoặc tích hợp ngoài phụ thuộc runtime/provider người dùng cấu hình.
3. Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.
4. Claude Code CLI và Gemini CLI là hai runtime MVP ưu tiên; khả năng thực tế tùy thuộc phiên bản, cài đặt và quyền trên máy.
5. Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.
6. Chi phí/usage có thể không khả dụng hoặc chỉ ước tính; sản phẩm không hứa hẹn số liệu chính xác nếu nguồn không cung cấp.
7. Ngưỡng SC là mục tiêu kiểm thử ban đầu, không phải cam kết trên mọi cấu hình phần cứng.
8. Các hành động có thể gây mất dữ liệu, truy cập ngoài workspace hoặc tác động đến dịch vụ bên ngoài cần bị giới hạn hoặc yêu cầu approval theo cấu hình.

### 12.2. Ràng buộc phạm vi

- Ứng dụng phải hoạt động hữu ích khi chỉ có một runtime.
- Mất kết nối với một runtime không được làm mất dữ liệu đã lưu hoặc làm treo toàn bộ giao diện.
- Runtime, model và MCP không được giả định là đáng tin cậy chỉ vì đã đăng ký.
- Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.

## 13. Kịch bản nghiệm thu MVP đầu cuối

**Mục tiêu mẫu:** người dùng yêu cầu xây dựng một REST API quản lý sản phẩm trong project đã chọn.

1. Người dùng chọn project, nhập mục tiêu và các tiêu chí nghiệm thu.
2. Orchestrator đề xuất task và dependency; người dùng xem kế hoạch trước khi chạy nếu chính sách yêu cầu.
3. Architect phân tích yêu cầu và bàn giao quyết định/đầu ra cho Developer.
4. Developer thực hiện task trong phạm vi workspace được cấp.
5. Reviewer đánh giá kết quả; nếu cần sửa, tạo handoff/rework liên kết với task ban đầu.
6. Tester chạy bước kiểm tra được phép và báo kết quả.
7. Canvas/timeline cập nhật task, agent, message, approval, lỗi và run state trong quá trình thực thi.
8. Người dùng có thể gửi chỉ dẫn, pause, resume hoặc stop; các hành động điều khiển được ghi lại.
9. Khi hoàn tất, ứng dụng hiển thị báo cáo, artifact, task chưa đạt, usage và nguồn của từng dữ liệu.
10. Sau khi mở lại ứng dụng, người dùng xem được lịch sử run và truy vết artifact về nguồn tạo.

**Điều kiện đạt MVP**

- Ít nhất hai agent chạy qua runtime thật trên máy của người dùng.
- Mỗi agent có session riêng hoặc ngữ cảnh thực thi tách biệt được nhận diện.
- Có task, dependency và trách nhiệm rõ ràng.
- Có ít nhất một trao đổi/handoff agent-to-agent được lưu và xem lại.
- Có điều khiển run và trạng thái realtime theo FR-034 đến FR-040.
- Có approval khi hành động thuộc chính sách yêu cầu.
- Có lịch sử bền vững, artifact có nguồn gốc và báo cáo cuối.
- Mọi giới hạn do runtime hoặc môi trường gây ra được nêu rõ, không thay bằng kết quả thành công giả.

## 14. Điều kiện sẵn sàng cho giai đoạn kế tiếp

Đặc tả này đủ cơ sở để:

- **Làm rõ (Clarify):** xác nhận giả định MVP, mức quyền mặc định, các runtime ưu tiên và tiêu chí hiệu năng trên máy mục tiêu.
- **Lập kế hoạch (Plan):** chia yêu cầu P0 thành vertical slice, thiết kế trạng thái/event và tạo kế hoạch kiểm thử.
- **Đặc tả theo module:** xem [danh mục module và ma trận truy vết FR](modules/README.md).

Các quyết định về framework, lưu trữ cụ thể, cấu trúc code, API chi tiết, workflow DSL và cơ chế sandbox thuộc tài liệu thiết kế/plan tiếp theo, không phải tiêu chí sản phẩm trong đặc tả này.
