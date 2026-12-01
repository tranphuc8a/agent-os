# MOD-16 — Reliability & Recovery

## 1. Mục đích và giá trị người dùng

Reliability & Recovery giúp người dùng biết dữ liệu nào đã được xác nhận lưu, điều gì đã xảy ra khi runtime/storage/kết nối lỗi, và bước nào có thể tiếp tục an toàn sau gián đoạn. Module ưu tiên trạng thái trung thực, audit/history có thể truy vết và không tuyên bố hoàn tất khi thiếu bằng chứng.

## 2. Phạm vi và mức ưu tiên

**MOD-16; P0.**

- Trong phạm vi: persistence cấu hình và trạng thái task/run/approval/event quan trọng sau xác nhận; giới hạn tải lịch sử/output; phân loại lỗi; biểu diễn reconnect và đồng bộ lại; recovery thận trọng sau restart/runtime death.
- Mọi trạng thái success/completed cần evidence tương ứng. Chỉ các bước được xác định an toàn mới auto-resume; những bước khác cần người dùng quyết định.
- Ngoài phạm vi: thay chính sách của từng module, tạo lại trạng thái runtime chưa biết, tự retry vượt cấu hình người dùng, hoặc đảm bảo recovery mà không có dữ liệu/evidence.
- Ràng buộc nền tảng: “Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.” “Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.”
- “Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.” “Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.”
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.

## 3. Vai trò và quan hệ module

- **Người dùng:** xem lỗi/connection state, quyết định hành động cần can thiệp sau gián đoạn.
- **Các module sở hữu trạng thái:** MOD-01 runtime; MOD-05 session; MOD-07 workflow/run; MOD-09 approval; MOD-14 artifact; MOD-04 task. MOD-16 giữ persistence/recovery evidence, không chiếm quyền sở hữu state semantics của chúng.
- **Quan hệ module:** MOD-08 hiển thị timeline/history; MOD-07 yêu cầu resume/retry; MOD-09 cần quyết định/audit bền vững; MOD-01/MOD-05/MOD-14 là nguồn runtime/session/artifact state.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Mỗi sự kiện có entity ID và nguồn; thao tác xác nhận thành công chỉ được phát ra sau khi dữ liệu tương ứng đã lưu bền vững hoặc có persistence acknowledgement.

**Luồng chính:**
1. Module sở hữu state gửi thay đổi quan trọng cùng entity, event ID, source, timestamp/sequence nếu có.
2. MOD-16 lưu cấu hình, task/run state, approval và critical event; chỉ xác nhận lưu khi có evidence từ storage.
3. Khi lỗi xảy ra, hệ thống lưu/hiển thị loại, trạng thái, thời điểm, context liên quan và next action nếu biết.
4. Nếu app/runtime/kết nối bị gián đoạn, UI hiển thị disconnected/unknown/out-of-sync thay vì giả định state.
5. Sau restart/reconnect, hệ thống lấy lại persisted state và đồng bộ event theo identity/order evidence; event trùng được khử trùng và event cũ không lùi state mới hơn.
6. Recovery phân loại mỗi bước: safe-to-resume có evidence thì auto-resume; bước còn lại dừng và hỏi người dùng. Retry tôn trọng cấu hình per-run và tạo lịch sử liên kết.
7. Output/history được phân trang hoặc giới hạn tải; dữ liệu bị lược bớt được báo rõ để không tạo ấn tượng đã tải toàn bộ.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| RR-001 | P0 | Lưu bền vững cấu hình, trạng thái task/run, approval và event quan trọng sau khi thao tác được xác nhận thành công. | FR-056 |
| RR-002 | P0 | Không báo persistence success trước acknowledgment/evidence lưu; nếu kết quả chưa rõ, giữ trạng thái `unknown` và hiển thị rằng thao tác chưa được xác nhận. | FR-056 |
| RR-003 | P0 | Phân trang/giới hạn tải history và output lớn; không tải toàn bộ output không giới hạn vào màn hình, và thông báo khi chỉ hiển thị một phần. | FR-057 |
| RR-004 | P0 | Hiển thị runtime/tool/storage/connection errors với state, timestamp, context liên quan và next action nếu biết. | FR-058 |
| RR-005 | P0 | Phân biệt lỗi retryable, lỗi cần người dùng xử lý và lỗi kết thúc run; chỉ retry theo giới hạn người dùng cấu hình, tạo attempt/history có liên kết. | FR-059 |
| RR-006 | P0 | Khi realtime connection mất, báo gián đoạn; khi phục hồi, đồng bộ trạng thái/timeline bằng event có ID và evidence. | FR-060 |
| RR-007 | P0 | Khử trùng event trùng; event đến lệch thứ tự không được âm thầm lùi state; khi ordering/state không thể xác minh, biểu diễn out-of-sync/unknown và cần reconcile. | FR-056, FR-060 |
| RR-008 | P0 | Sau interruption/restart chỉ auto-resume bước được xác định an toàn; hỏi người dùng về bước còn lại; không claim task/run/session completed khi thiếu evidence. | FR-056, FR-058–FR-060 |
| RR-009 | P0 | Phân biệt restart ứng dụng, runtime chết và mất kết nối; không suy ra runtime/session đã dừng hoặc tiếp tục chỉ từ app lifecycle. | FR-058, FR-060 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- **Persistence:** `pending`, `confirmed`, `failed`, `unknown`. Chỉ `confirmed` sau evidence lưu bền vững; action UI có thể rollback hoặc báo chưa xác nhận nếu save lỗi.
- **Connection/sync:** `connected`, `disconnected`, `syncing`, `out of sync`, `unknown`. Reconnect không đồng nghĩa event/state đã đồng bộ xong.
- **Recovery decision:** `safe to resume`, `requires user decision`, `blocked`, `unknown`; mỗi quyết định có evidence/reason, thời điểm, entity/run/step liên quan.
- **Error class:** retryable, user action required, terminal; phân loại phải dựa trên bằng chứng/nguồn lỗi, không chỉ tên hoặc text tự do.
- **Event:** entity ID, unique event ID, nguồn, thời gian/sequence nếu có, correlation tới run/attempt/approval/session/task. Idempotency ngăn duplicate tạo side effect thứ hai.
- **Trạng thái cross-module:** Task, workflow node, agent, session, approval, runtime và run có vocabulary riêng. MOD-16 lưu/đồng bộ state có nguồn; không biến trạng thái `unknown` thành completed, hoặc gán cùng một state cho thực thể khác loại.
- **Retry:** giới hạn do người dùng đặt cho từng run; lần retry có attempt ID mới và liên kết lần trước. Không phát minh fixed default hoặc retry ngầm.
- **Output:** giới hạn hiển thị không được xóa/ghi đè nguồn đã lưu; người dùng biết phạm vi đang xem và có thể tải trang/đoạn kế tiếp nếu khả dụng.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- **Storage write failure:** không xác nhận action đã lưu; giữ thông tin lỗi/context, ngăn trạng thái dựa trên thao tác chưa xác nhận được hiển thị như bền vững.
- **Restart khi run đang chạy:** trạng thái cuối persisted được hiển thị cùng thời điểm; nếu không thể xác minh tiến trình hiện tại thì run/step là `unknown` hoặc cần xử lý, không tự completed.
- **Runtime chết:** báo runtime error với context; không nhầm với app disconnect. Retry/restart chỉ khi được người dùng cấu hình/xác nhận và runtime capability cho phép.
- **Realtime disconnect:** giữ state cuối biết được kèm timestamp/disconnected; trong lúc reconnect, event đến muộn được reconciled, không tạo duplicate hay lùi state.
- **Event trùng/lệch thứ tự:** ID trùng không chạy side effect lần hai; thiếu sequence/evidence để xác định trạng thái mới hơn thì đánh dấu out-of-sync và chờ reconcile/user decision.
- **Output quá lớn:** phân trang/giới hạn; không làm giả rằng nội dung chưa tải không tồn tại. Không để output che lấp event/approval/error quan trọng.
- **Recovery safety:** safe auto-resume chỉ khi step xác định idempotent/chưa tạo side effect hoặc có bằng chứng trạng thái cho phép tiếp tục; nếu không xác định được, dừng hỏi người dùng. Không tự retry destructive action hoặc action có approval pending.
- **Permissions:** recovery không mở rộng quyền; approval đã lưu chỉ áp dụng đúng action/scope. Nếu quyền/target thay đổi, quay lại MOD-09 để đánh giá.
- **Completion:** run/task/session chỉ completed theo module sở hữu và evidence. MOD-16 không tổng hợp completion dựa trên absence of errors, message text, reconnect hoặc app restart.

## 8. Tiêu chí nghiệm thu

```gherkin
Given người dùng thay đổi cấu hình hoặc approval
When storage chưa xác nhận lưu thành công
Then giao diện không báo thao tác đã được lưu và hiển thị trạng thái chưa xác định/lỗi cùng context

Given lịch sử/output lớn hơn giới hạn tải
When người dùng mở run
Then chỉ trang/đoạn giới hạn được tải, UI cho biết còn nội dung chưa tải và không khẳng định đã hiển thị toàn bộ

Given realtime connection bị gián đoạn khi run đang hoạt động
When người dùng xem run
Then giao diện báo disconnected và trạng thái gần nhất đã xác nhận, không suy ra run completed

Given reconnect trả về một event đã nhận trước đó và một event đến trễ
When hệ thống đồng bộ timeline
Then event trùng không tạo side effect/lịch sử trùng và event cũ không lùi state mới hơn

Given ứng dụng restart trong lúc một bước có thể đã tạo side effect
When recovery không thể xác minh bước đó an toàn để tiếp tục
Then bước không auto-resume và người dùng được hỏi cách xử lý

Given một bước đã được xác minh an toàn để tiếp tục
When recovery xử lý run sau interruption
Then chỉ bước đó được auto-resume và các bước khác vẫn chờ quyết định người dùng

Given không có evidence acceptance criteria đã verify
When reconnect/retry/restart hoàn tất
Then task/run không được báo completed chỉ vì đã phục hồi kết nối
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-01, MOD-05, MOD-07–MOD-09 và MOD-14; MOD-08 hiển thị history/timeline.
- Limit/pagination UI cụ thể, retention policy, nguồn event sequence và cách lưu bền vững để lại cho plan; FR không ấn định một storage technology.
- Retry limits do người dùng đặt cho từng run; không có default do module tự đặt. Quy tắc auto-resume chỉ áp dụng với evidence an toàn.
