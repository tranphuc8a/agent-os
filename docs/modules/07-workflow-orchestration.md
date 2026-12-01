# MOD-07 — Workflow & Orchestration

## 1. Mục đích và giá trị người dùng

Workflow & Orchestration biến mục tiêu đã được người dùng xác nhận thành kế hoạch chạy có thể truy vết, gồm các bước tuần tự/song song, quan hệ dependency, agent tham gia và kết quả. Người dùng xem được khác biệt giữa định nghĩa workflow, một lần run và snapshot cấu hình bất biến của run đó.

## 2. Phạm vi và mức ưu tiên

**MOD-07; P0 cho điều phối cơ bản.** Visual editor và dynamic orchestration là P1, không thuộc tiêu chí nghiệm thu MVP.

- **P0:** điều phối nhiều agent cho một mục tiêu; bước tuần tự và nhánh song song có giới hạn đồng thời do người dùng cấu hình; prerequisite/dependency; plan và run snapshot cần người dùng xác nhận; trạng thái run; pause/resume ở cấp điều phối, stop/retry theo bằng chứng và capability; history liên kết.
- **P1, ngoài tiêu chí MVP:** canvas trực quan để thiết kế/lưu workflow (FR-032); tạo task/agent tham gia khi đang chạy (FR-033).
- Mỗi run phải được người dùng xác nhận. Người dùng đặt concurrency và retry cho run; module không tự đặt một giá trị mặc định cố định hoặc âm thầm bắt đầu run.
- Runtime baseline P0 là `start`, `output`, `stop`. Pause/resume run ở cấp điều phối không cần runtime pause capability: pause ngăn lập lịch công việc mới, còn bước/session đang chạy giữ trạng thái riêng và được báo rõ. Pause/resume trực tiếp một bước/session là control runtime tùy chọn, chỉ dùng sau capability check.
- Ngoài phạm vi: quản lý task/acceptance thay MOD-04, quyền thay MOD-09, session thay MOD-05, persistence/recovery thay MOD-16.
- Ràng buộc nền tảng: “Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.” “Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.”
- “Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.” “Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.”
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.

## 3. Vai trò và quan hệ module

- **Người dùng:** đặt hoặc xác nhận mục tiêu/plan; cung cấp giới hạn concurrency và retry cho mỗi run; xác nhận bắt đầu từng run; chọn xử lý khi trạng thái không rõ.
- **Owner/contributor/reviewer:** MOD-04 gán vai trò task; orchestrator phân công bước trong giới hạn cấu hình và hiển thị trách nhiệm.
- **Quan hệ module:** MOD-04 cung cấp task, dependency và acceptance criteria; MOD-06 cung cấp message/handoff; MOD-05 thực hiện session; MOD-09 kiểm tra quyền/approval; MOD-16 lưu run/evidence và phục hồi; MOD-08 quan sát run.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Project/workspace, task/agent và capability runtime liên quan đã được xác định; dependency không có chu trình; quyền truy cập đã được kiểm tra. Người dùng cung cấp concurrency/retry cho run và xác nhận kế hoạch/run trước khi thực thi.

**Luồng chính:**
1. Người dùng chọn hoặc tạo workflow definition và mục tiêu/task liên quan.
2. Orchestrator lập kế hoạch, kiểm tra dependency/cycle, runtime capability, quyền và giới hạn đã cấu hình; hiển thị các bước, agent, điều kiện, mức concurrency/retry và rủiгээр đã biết.
3. Người dùng xác nhận kế hoạch và cấu hình run. Chỉ sau xác nhận, hệ thống tạo run cùng snapshot definition, agent/configuration, dependency và giới hạn.
4. Orchestrator thực hiện bước tuần tự hoặc song song nhưng không vượt concurrency người dùng cấu hình; bước phụ thuộc chỉ bắt đầu khi prerequisites thỏa mãn. Khi run được pause, scheduler ngăn bắt đầu bước mới; bước/session đang chạy tiếp tục trạng thái thực tế cho tới khi có evidence khác.
5. Mỗi transition được ghi bằng event có nguồn/thời điểm; run/node/task/agent/session giữ trạng thái riêng. Approval checkpoint dừng bước cần quyết định theo MOD-09.
6. Người dùng có thể gửi chỉ dẫn bổ sung tới agent/run đang hoạt động khi runtime hỗ trợ; kết quả gửi chỉ được phản ánh theo bằng chứng. Nếu capability không được hỗ trợ/chưa xác minh, hệ thống nêu giới hạn và trạng thái, không tuyên bố đã gửi/đã nhận. Người dùng cũng có thể yêu cầu pause, resume, stop hoặc retry; retry tạo attempt/history mới liên kết run gốc và mọi kết quả chỉ được phản ánh sau bằng chứng.
7. Definition thay đổi sau khi run bắt đầu chỉ ảnh hưởng run mới; run hiện tại tiếp tục dùng snapshot đã xác nhận.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| WO-001 | P0 | Cho phép một run điều phối nhiều agent trên cùng một mục tiêu. | FR-023 |
| WO-002 | P0 | Hỗ trợ bước tuần tự và nhánh song song; giới hạn concurrency được người dùng đặt cho từng run, không có giá trị mặc định do module tự phát minh. | FR-024, FR-045 |
| WO-003 | P0 | Task phụ thuộc chỉ chạy khi dependency thỏa mãn; cycle bị từ chối; failed/unmet prerequisite block dependent và nêu nguyên nhân. | FR-025 |
| WO-004 | P0 | Lưu plan, phân công, trạng thái, kết quả và thay đổi plan trong suốt run với liên kết tới run/attempt. | FR-026 |
| WO-005 | P0 | Phân biệt workflow definition, run và snapshot cấu hình của run; không dùng chung ID hoặc trạng thái cho ba đối tượng. | FR-030 |
| WO-006 | P0 | Yêu cầu người dùng xem/xác nhận plan, đặt concurrency/retry và xác nhận từng run trước khi khởi chạy; không bắt đầu run khi thiếu xác nhận hoặc cấu hình cần thiết. | FR-023–FR-025, FR-045 |
| WO-007 | P0 | Sửa definition không thay đổi âm thầm bất kỳ run/snapshot đã bắt đầu. | FR-031 |
| WO-008 | P0 | Hiển thị run/node/agent/task state theo event thực tế, phân biệt pending, running, waiting, blocked, failed, completed, cancelled và awaiting approval khi phù hợp. | FR-034, FR-035 |
| WO-009 | P0 | Cho phép người dùng pause/resume run ở cấp điều phối: pause ngăn lập lịch bước mới và báo riêng các bước/session còn hoạt động; resume mở lại điều phối theo dependency. Xác nhận trạng thái sau evidence scheduler. Stop dùng `stop` theo capability; pause/resume trực tiếp bước/session là runtime-specific và phải qua capability check. | FR-037, FR-038 |
| WO-010 | P0 | Retry bước lỗi theo giới hạn người dùng cấu hình; mỗi retry tạo attempt/lịch sử mới và liên kết tới bước/run trước đó, không xóa failure cũ. | FR-037, FR-045 |
| WO-011 | P0 | Hỗ trợ giới hạn thời gian nếu được cấu hình; concurrency và retry do người dùng đặt/xác nhận cho mỗi run, không có giá trị mặc định cố định và không được âm thầm vượt giới hạn. | FR-045 |
| WO-012 | P1 | Visual workflow editor với node/edge/condition/node configuration; không bắt buộc cho MVP. | FR-032 |
| WO-013 | P1 | Tạo task/agent khi đang chạy và hiển thị thay đổi động; không bắt buộc cho MVP. | FR-033 |
| WO-014 | P0 | Cho phép người dùng gửi chỉ dẫn bổ sung tới agent/run đang hoạt động khi runtime hỗ trợ. Chỉ báo gửi/nhận thành công theo bằng chứng; nếu capability không hỗ trợ hoặc chưa xác minh, hiển thị giới hạn/trạng thái và không claim đã gửi. | FR-038 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- **Definition:** cấu hình được lưu/version; không mang trạng thái thực thi của một run.
- **Run:** riêng mỗi lần thực thi; trạng thái theo mô hình `queued`, `planning`, `running`, `waiting`, `awaiting approval`, `blocked`, `paused`, `completed`, `failed`, `cancelled` của `docs/spec.md`. Mỗi transition có timestamp/source/evidence.
- **Snapshot:** bản chụp definition, task/dependency, agent config, runtime/capability evidence, quyền áp dụng và giới hạn concurrency/retry đã được xác nhận tại thời điểm run bắt đầu. Thay đổi sau đó không sửa snapshot.
- **Node/attempt:** trạng thái node và lần thử tách riêng run/task/session. Retry là attempt mới; terminal state cũ còn truy vết được.
- Cấu hình concurrency/retry phải được người dùng đặt hoặc xác nhận cho mỗi run. Thiếu giá trị bắt buộc thì dừng tại bước xác nhận và hỏi, không tự chọn default.
- Run `completed` chỉ khi mọi bước bắt buộc được xác minh hoàn tất và acceptance criteria task đã verified. Message, terminal text hoặc snapshot không phải bằng chứng hoàn tất tự thân.
- Runtime `start/output/stop` chỉ được dùng sau capability check; native control trực tiếp bước/session như pause/resume chỉ được báo thành công nếu có capability và evidence phù hợp. Quy tắc này không áp dụng cho pause/resume run ở cấp scheduler.
- Run `paused` xác nhận scheduler đã ngừng dispatch bước mới; không hàm ý các bước/session đang chạy đã bị runtime tạm dừng. Các bước đó giữ state riêng theo evidence. Run `resumed` xác nhận scheduler đã mở lại điều phối; không hàm ý session trước đó tự tiếp tục nếu runtime không hỗ trợ.
- Chỉ dẫn bổ sung là hành động riêng với pause/resume/stop. Gửi khi run/agent đang hoạt động và capability đã xác minh; nếu không hỗ trợ/chưa xác minh, không gọi như thể thành công, không claim delivery/receipt và hiển thị limitation cùng trạng thái chưa gửi/không xác minh.
- `stop` run không đồng nghĩa mọi session đã kết thúc; module chỉ đánh dấu run `cancelled` sau khi kết quả dừng được xác minh hoặc hiển thị trạng thái chưa xác định/đang xử lý.
- Nếu không xác minh được scheduler dispatch gate, pause/resume run ở cấp điều phối vẫn pending/unknown; giữ trạng thái evidence gần nhất của các bước đang chạy và không suy ra chúng đã pause/resume. Thiếu native runtime control không ngăn xác nhận run-level pause/resume khi scheduler gate đã được xác minh.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- **Cycle/dependency:** từ chối cấu hình cycle. Failed/unmet prerequisite block dependent node/task, nêu dependency và lý do, không chạy dependent.
- **Approval:** node cần approval dừng tại checkpoint; chỉ MOD-09 phát hành quyết định. Denied/expired giữ nguyên lịch sử và truyền trạng thái rõ tới run/message.
- **Runtime capability thiếu:** không gọi control runtime unsupported như thể đã chạy; giữ trạng thái phù hợp (`waiting`, `blocked`, `unknown`) và giải thích cần người dùng xử lý. Run-level scheduler pause/resume vẫn khả dụng độc lập.
- **Scheduler pause/resume không xác minh:** giữ state evidence gần nhất và báo yêu cầu pending/unknown; không tuyên bố scheduler đã pause/resume nếu chưa xác nhận dispatch gate.
- **Native pause/resume không hỗ trợ:** không claim bước/session đã tạm dừng/tiếp tục; nêu giới hạn. Điều này không ngăn pause run ở cấp scheduler.
- **Stop:** dùng `stop` khi capability đã xác minh; nếu không có xác nhận kết thúc, run không được báo cancelled/completed. Người dùng được thông báo còn session/bước có thể tiếp tục.
- **Retry:** chỉ thực hiện trong giới hạn đã người dùng đặt và sau khi người dùng xác nhận retry; phân loại lỗi theo MOD-16. Hết giới hạn thì chờ người dùng, không tự retry thêm.
- **Recovery:** sau gián đoạn, auto-resume chỉ bước được xác định an toàn. Với bước khác, hỏi người dùng trước khi resume/retry; kết quả không rõ không được báo completed.
- **Quyền/workspace:** trước mỗi action kiểm tra MOD-09; in-workspace access được grant, hành động destructive/ngoài workspace cần approval. Approval gắn action cụ thể và run.
- **Chỉnh sửa workflow đang chạy:** run giữ snapshot; yêu cầu áp dụng thay đổi hiện tại phải được tạo/xác nhận như run hoặc thay đổi mới, không mutate lịch sử.

## 8. Tiêu chí nghiệm thu

```gherkin
Given workflow có bước tuần tự và nhánh song song với dependency hợp lệ
And người dùng đã đặt concurrency/retry và xác nhận plan/run
When orchestration bắt đầu
Then run thực thi theo dependency và không vượt giới hạn concurrency đã xác nhận

Given người dùng chưa đặt giới hạn cần thiết hoặc chưa xác nhận run
When họ yêu cầu bắt đầu workflow
Then hệ thống yêu cầu cấu hình/xác nhận và không khởi chạy run

Given dependency của task B là task A và task A chưa thỏa mãn hoặc failed
When orchestrator đánh giá task B
Then task B bị block với nguyên nhân và không được chạy

Given definition được sửa sau khi run R bắt đầu
When người dùng xem run R và bắt đầu run mới
Then R giữ snapshot ban đầu còn run mới dùng definition đã sửa sau khi được xác nhận

Given run có bước đang hoạt động và runtime không hỗ trợ native pause
When người dùng pause run
Then scheduler ngừng dispatch bước mới và run chỉ được xác nhận paused sau khi dispatch gate có evidence
And các bước/session đang hoạt động giữ trạng thái thực tế và được hiển thị riêng
And hệ thống không tuyên bố các bước/session đó đã bị runtime tạm dừng

Given run đã pause ở cấp scheduler
When người dùng resume run
Then scheduler mở lại điều phối các bước đủ điều kiện theo dependency và giới hạn đã xác nhận
And các bước/session đang hoạt động tiếp tục giữ trạng thái theo evidence runtime

Given người dùng yêu cầu pause một session cụ thể nhưng runtime chưa xác minh native pause
When hệ thống xử lý yêu cầu
Then session không được báo paused và giới hạn capability được hiển thị

Given agent/run đang hoạt động và runtime đã xác minh hỗ trợ gửi chỉ dẫn bổ sung
When người dùng gửi chỉ dẫn mới tới agent/run đó
Then hệ thống gửi chỉ dẫn và chỉ hiển thị sent/received theo bằng chứng runtime tương ứng

Given agent/run đang hoạt động nhưng runtime không hỗ trợ hoặc chưa xác minh capability gửi chỉ dẫn bổ sung
When người dùng yêu cầu gửi chỉ dẫn
Then hệ thống không claim đã gửi/đã nhận và hiển thị trạng thái chưa gửi/không xác minh cùng giới hạn capability

Given bước run lỗi và giới hạn retry đã được người dùng đặt
When người dùng xác nhận retry
Then attempt mới được ghi và liên kết với run/bước/lỗi trước; lịch sử attempt cũ vẫn tồn tại

Given run bị gián đoạn và trạng thái một bước không thể xác minh
When recovery đánh giá khả năng tiếp tục
Then chỉ bước xác định an toàn mới auto-resume; bước còn lại cần người dùng quyết định và run không được báo completed
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-04–MOD-06; tích hợp MOD-09 và MOD-16; trạng thái/timeline được MOD-08 quan sát.
- P1: visual editor và dynamic orchestration (FR-032–FR-033), không thuộc tiêu chí MVP.
- Cách thể hiện từng loại limit, thuật toán lập lịch, định dạng definition/snapshot và capability runtime cụ thể để lại cho plan. Không đặt concurrency/retry mặc định hoặc hứa control ngoài evidence.
