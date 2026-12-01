# MOD-09 — Permissions & Approval

## 1. Mục đích và giá trị người dùng

Permissions & Approval giới hạn agent/action vào workspace và phạm vi tài nguyên người dùng đã grant, đồng thời dừng hành động cần quyết định để người dùng approve hoặc deny. Mọi quyết định/quyền thay đổi và hành động có tác động đều có audit history để người dùng biết điều gì được phép và điều gì đã xảy ra.

## 2. Phạm vi và mức ưu tiên

**MOD-09; P0 cho quyền truy cập, approval checkpoint và audit; cấu hình quyền chi tiết/mức tự chủ là P1.**

- **P0:** xác định workspace/scope được cấp; kiểm tra quyền trước action; in-workspace access được phép; hành động destructive hoặc ngoài granted workspace cần approval; approve/deny; decision state được truyền về workflow; audit record cho approval, denial, permission change và impactful action.
- **P0, phối hợp MOD-07:** hỗ trợ giới hạn thời gian nếu được cấu hình; concurrency và retry mỗi run do người dùng đặt/xác nhận, không có giá trị mặc định cố định và không được vượt giới hạn đã xác nhận.
- **P1, ngoài tiêu chí MVP:** cấu hình quyền theo agent/project/action/resource (FR-047) và preset autonomy levels (FR-048). Hiển thị quyền thực tế được cấp nếu có cấu hình; nhãn autonomy không thay quyền thực tế.
- Không mở rộng scope/quyền ngầm. Module không tự thực thi action, thay workflow/run, hoặc định nghĩa policy của skill/MCP P1.
- Ràng buộc nền tảng: “Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.” “Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.”
- “Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.” “Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.”
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.

## 3. Vai trò và quan hệ module

- **Người dùng:** chủ thể duy nhất ra quyết định approval trong phiên bản đầu; grant/revoke workspace scope và approve/deny request.
- **Agent/action requester:** nêu action, target/resource, lý do, phạm vi và run/task liên quan; không thể cấp quyền cho chính mình.
- **Workflow/run:** dừng tại checkpoint khi action cần approval; tiếp tục chỉ theo quyết định được ghi nhận.
- **Quan hệ module:** MOD-03 xác định project/workspace; MOD-07 tạo action/checkpoint; MOD-16 lưu quyết định/audit bền vững và recovery; MOD-10–MOD-11 tích hợp enforcement cho skills/tools/MCP nếu các module đó được triển khai.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Workspace/scope đã được chỉ định; action có requester, target, loại, lý do và run/context nếu có. Quyền của action phải được đánh giá trước execution.

**Luồng chính:**
1. MOD-09 đánh giá action theo scope hiện được grant và phân loại tác động.
2. Truy cập được cấp trong workspace được phép có thể tiếp tục; action destructive hoặc ngoài workspace chuyển thành `awaiting approval` trước khi thực thi.
3. Người dùng xem action/target, workspace, hậu quả đã biết, requester/run và approve hoặc deny.
4. Quyết định được ghi bền vững và audit trước khi được truyền lại cho workflow; approval chỉ áp dụng cho action/scope/target được trình bày.
5. Khi approve, requester có thể thực hiện đúng action đã duyệt; action khác, target khác hoặc scope thay đổi cần đánh giá/approval mới.
6. Khi deny, action không được thực hiện và trạng thái/message rõ ràng được truyền về workflow. Timeout hoặc chưa quyết định giữ action chưa được cấp phép.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| PA-001 | P0 | Cho phép người dùng xác định workspace và phạm vi tài nguyên agent được phép truy cập; không mở rộng phạm vi âm thầm. | FR-041 |
| PA-002 | P0 | Kiểm tra quyền của mỗi tool/action trước khi thực thi; action không được cấp phải bị chặn hoặc đi qua approval thích hợp, không tự nâng quyền. | FR-042 |
| PA-003 | P0 | Cho phép truy cập trong workspace đã grant; destructive action hoặc action ngoài scope dừng tại approval checkpoint trước execution. | FR-041–FR-043 |
| PA-004 | P0 | Action được phân loại cần approval ở trạng thái chờ cho tới khi người dùng quyết định; không thực thi khi pending, timeout, hoặc decision chưa lưu được xác nhận. | FR-043 |
| PA-005 | P0 | Người dùng có thể deny; denial được lưu và truyền thành trạng thái/message nhìn thấy được cho workflow/requester. | FR-044 |
| PA-006 | P0 | Ghi audit record cho approval, denial, quyền thay đổi và action có tác động, gồm chủ thể, action/target, quyết định/kết quả, thời điểm và liên kết run/context khi có. | FR-046 |
| PA-007 | P0 | Approval gắn với action cụ thể, target, scope và run/context; không tái sử dụng cho action khác hoặc phạm vi rộng hơn. | FR-042–FR-046 |
| PA-008 | P1 | Cho phép cấu hình quyền chi tiết theo agent, project, loại hành động và phạm vi tài nguyên; không bắt buộc MVP. | FR-047 |
| PA-009 | P1 | Cung cấp preset mức tự chủ nếu được triển khai, đồng thời cho người dùng thấy quyền thực tế đã cấp; preset không thay thế kiểm tra quyền. | FR-048 |
| PA-010 | P0 | Phối hợp MOD-07 để hỗ trợ giới hạn thời gian nếu được cấu hình và yêu cầu concurrency/retry do người dùng đặt/xác nhận cho từng run; không tự đặt default hoặc cho phép vượt giới hạn. | FR-045 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- **Grant:** xác định owner/user, workspace/resource scope và trạng thái hiệu lực; không suy ra quyền ngoài scope.
- **Approval request:** `awaiting approval`, `approved`, `denied`, `expired`, `cancelled`, hoặc `unknown` khi không xác minh được persistence/decision. `expired`/`cancelled` không đồng nghĩa `denied`.
- **Action:** trạng thái thực thi tách biệt approval. Approval được lưu không chứng minh action đã chạy/thành công; action success cần bằng chứng riêng từ executor.
- **Audit:** record bất biến theo sự kiện đã xác nhận, gắn action, target, chủ thể, decision, timestamp, kết quả và run/task/project liên quan nếu có. Không ghi nhận quyết định thành công trước khi persistence được xác nhận.
- Người dùng chỉ approve nội dung được trình bày; thay đổi action, target, workspace scope hoặc run sau approval làm mất tính áp dụng của approval đó và yêu cầu kiểm tra lại.
- In-workspace action không destructive được phép trong scope đã grant; action destructive trong workspace vẫn cần approval. Ngoài workspace luôn cần approval, không tự động mở rộng grant.
- Run thiếu concurrency/retry chưa được người dùng đặt/xác nhận phải dừng trước execution; việc thực thi/đếm retry thuộc MOD-07. Time limit được áp dụng khi người dùng cấu hình.
- P1 detailed permission/autonomy configuration không phải điều kiện nghiệm thu MVP.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- **Chưa quyết định/timeout:** action giữ `awaiting approval` đến khi hết hạn theo policy đã cấu hình; không được thực thi. Không tự chuyển thành deny/approve. Nếu không có expiry evidence, giữ `unknown/awaiting` và yêu cầu người dùng xử lý.
- **Denial:** giữ action chưa thực hiện; phát message/state denial cho workflow; không lặp request để lách quyết định.
- **Audit/persistence failure:** nếu không thể xác nhận decision/audit đã lưu, không truyền approval như đã thành công và không cho action tiếp tục.
- **Scope thay đổi/revoke:** hành động pending được đánh giá lại trước execution; approval cũ không được dùng cho request có nội dung/scope khác. Ghi audit quyền thay đổi và ảnh hưởng đã xác minh.
- **Symlink/đường dẫn không xác định hoặc target không phân loại được:** coi scope là chưa xác minh; không báo in-scope, không tự thực thi, chuyển người dùng xem xét/approval.
- **Action không thể thực thi sau approval:** giữ approval và audit decision; ghi failure của action riêng, không đổi decision thành denial hoặc thành công.
- **Recovery:** sau restart, khôi phục approval/audit đã xác nhận lưu. Approval pending vẫn pending/unknown; action chỉ auto-resume nếu MOD-16 xác định an toàn và scope/approval còn khớp. Không claim completed khi chưa có execution evidence.

## 8. Tiêu chí nghiệm thu

```gherkin
Given agent có workspace scope được grant
When agent thực hiện action không destructive trong scope đó
Then action được kiểm tra quyền trước khi thực thi và không cần approval bổ sung

Given action xóa tài nguyên trong workspace được grant
When requester gửi action
Then action dừng tại awaiting approval và chưa được thực thi

Given action hướng tới tài nguyên ngoài workspace đã grant
When requester gửi action
Then action dừng ở approval checkpoint và hệ thống không mở rộng scope ngầm

Given một approval request đang chờ
When người dùng deny
Then denial được lưu/audit và truyền thành trạng thái/message nhìn thấy được; action không chạy

Given approval request timeout hoặc người dùng chưa quyết định
When workflow kiểm tra checkpoint
Then action vẫn chưa được cấp phép và trạng thái không bị giả thành approved hoặc denied

Given người dùng approve action A trên target X
When requester đổi action hoặc target sang Y
Then approval cũ không áp dụng và request mới cần đánh giá/approval riêng

Given persistence của quyết định hoặc audit không xác nhận thành công
When người dùng approve
Then action không được cho chạy như thể đã được approve bền vững

Given run chưa có concurrency hoặc retry do người dùng đặt/xác nhận
When workflow yêu cầu bắt đầu run
Then run chưa được thực thi và người dùng được yêu cầu đặt/xác nhận các giá trị đó
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-03 Project Management và MOD-07 Workflow & Orchestration; enforcement tích hợp MOD-10–MOD-11.
- MOD-16 xử lý persistence/recovery; MOD-08 có thể hiển thị timeline/audit event.
- P1: schema cấu hình quyền chi tiết và preset autonomy; không thuộc acceptance MVP.
- Cách phân loại chính xác từng action ngoài các nguyên tắc đã duyệt, thời lượng timeout và UI trình bày approval để lại cho plan; không mặc định timeout, không mặc định đồng ý.
