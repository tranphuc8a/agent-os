# MOD-06 — Collaboration Engine

## 1. Mục đích và giá trị người dùng

Collaboration Engine lưu và chuyển tiếp trao đổi có ngữ cảnh giữa các agent trong cùng task/run, để người dùng theo dõi ai đang yêu cầu, trả lời hoặc bàn giao việc gì. Message và handoff là dữ liệu sản phẩm có thể truy vết, không phải bằng chứng thay thế cho trạng thái task, session hay run.

## 2. Phạm vi và mức ưu tiên

**MOD-06; P0.** Module này bao gồm message gắn với task/run, định danh và trạng thái gửi/nhận, correlation, handoff có cấu trúc và trách nhiệm owner/contributor/reviewer trong trao đổi.

- Trong phạm vi: request, question, response, report, handoff và error; người gửi/người nhận; timestamp; trạng thái; liên kết với task/run; nội dung handoff có khi có dữ liệu tương ứng.
- Ngoài phạm vi: tự quyết định quyền thay MOD-09, tạo dependency hay hoàn tất task thay MOD-04, điều phối run thay MOD-07, hoặc suy ra thành công từ nội dung message.
- Tất cả tiêu chí nghiệm thu tại đây là P0 theo FR-026–FR-029. Không nâng tính năng P1/P2 từ module khác vào MVP.
- Ràng buộc nền tảng: “Phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân.” “Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu; macOS có thể được bổ sung sau khi kiểm chứng.”
- “Mọi tính năng riêng của runtime là tùy chọn và phải qua kiểm tra capability.” “Không hiển thị trạng thái hoặc khả năng thành công nếu chưa có bằng chứng tương ứng.”
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.

## 3. Vai trò và quan hệ module

- **Người dùng:** xem trao đổi, xác nhận hoặc xử lý nội dung cần quyết định; phiên bản đầu tiên giả định một người dùng trên một máy cá nhân.
- **Owner:** chịu trách nhiệm đầu mối cho task được giao; nhận handoff/kết quả của contributor và chuyển vấn đề cần quyết định cho người dùng hoặc workflow.
- **Contributor:** thực hiện phần việc được giao và gửi report, response, error hoặc handoff tới người nhận được chỉ định.
- **Reviewer:** xem xét kết quả được giao và gửi response/report; message không tự đánh dấu tiêu chí nghiệm thu là verified.
- **Quan hệ module:** MOD-04 cung cấp task và vai trò; MOD-05 cung cấp session liên quan; MOD-07 cung cấp run/correlation và các quyết định điều phối; MOD-16 lưu bền vững và đồng bộ event; MOD-09 áp dụng quyền khi message yêu cầu hành động cần approval.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Task/run tồn tại nếu message gắn với một trong hai; sender và recipient được định danh trong ngữ cảnh đó. Message không gắn task/run chỉ được dùng khi sản phẩm có ngữ cảnh tương ứng, không tạo ngầm task hoặc run.

**Luồng chính:**
1. Agent hoặc người dùng tạo message với loại, sender, recipient và task/run liên quan khi có.
2. Hệ thống gán định danh ổn định, thời điểm và correlation phù hợp; message được lưu trước khi xác nhận đã ghi nhận.
3. Hệ thống cập nhật trạng thái gửi/nhận theo bằng chứng của việc xếp hàng, gửi hoặc nhận; trạng thái chưa xác minh được giữ `unknown`.
4. Recipient nhận nội dung và có thể gửi response, report, question, error hoặc handoff mới, liên kết về message/run liên quan.
5. Handoff mang theo summary, artifact, decisions, open issues và next action khi dữ liệu đó có; thiếu dữ liệu được thể hiện là chưa cung cấp, không tự lấp chỗ trống.
6. Người dùng có thể lần theo message tới task, run và session; chỉ module sở hữu tương ứng mới đổi trạng thái task/session/run.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| CE-001 | P0 | Lưu kế hoạch/phân công liên quan tới trao đổi, trạng thái, kết quả và thay đổi kế hoạch trong suốt run bằng message/event có thể truy vết; không coi message là trạng thái run. | FR-026 |
| CE-002 | P0 | Hỗ trợ các loại `request`, `question`, `response`, `report`, `handoff`, `error`; mỗi message liên kết task/run khi có dữ liệu tương ứng. | FR-027 |
| CE-003 | P0 | Mỗi message có ID ổn định, sender, recipient, thời điểm, loại và trạng thái gửi/nhận; correlation tới task/run/message liên quan được giữ khi có. | FR-028 |
| CE-004 | P0 | Ghi nhận trạng thái gửi/nhận theo bằng chứng. Không gán `delivered`/`received` chỉ vì message đã được tạo hoặc gửi yêu cầu. | FR-028 |
| CE-005 | P0 | Handoff chứa summary, artifact, decisions, open issues và next action khi các trường đó có dữ liệu; người gửi/recipient có thể nhận biết trường còn thiếu. | FR-029 |
| CE-006 | P0 | Giữ lịch sử message và handoff có thứ tự/correlation đủ để lần theo task/run; message lỗi, đến trễ hoặc trùng không được âm thầm ghi đè nội dung hay trạng thái mới hơn. | FR-026–FR-029 |
| CE-007 | P0 | Owner, contributor và reviewer được thể hiện theo vai trò đã gán; một report/review/handoff không tự xác nhận acceptance criteria hoặc hoàn tất task. | FR-026–FR-029 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Trạng thái message mô tả **vận chuyển**, không mô tả tiến độ task/run: `queued`, `sent`, `received`, `failed`, `unknown`. Chỉ hiển thị trạng thái cao hơn khi có xác nhận tương ứng; `received` không đồng nghĩa đã đọc hoặc đã chấp nhận.
- Message lưu ID, loại, sender/recipient, thời điểm, payload, liên kết task/run/session nếu có, correlation/idempotency key và bằng chứng trạng thái gửi/nhận.
- Handoff ghi các trường đã cung cấp và các trường thiếu; artifact chỉ được liên kết nếu tồn tại và có thể truy cập.
- Message đến trễ vẫn được lưu trong lịch sử với thời điểm/sequence nguồn nếu có; không thay thế trạng thái hiện tại bằng nội dung cũ.
- Kiểm tra sender/recipient và liên kết trong ngữ cảnh hiện tại. Message thiếu recipient hoặc context cần thiết không được báo gửi thành công.
- Chỉ message có thể ghi bền vững mới được xác nhận là đã lưu; nếu persistence chưa xác minh, báo lỗi/unknown.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- **Gửi thất bại:** giữ message và context nếu đã lưu; đánh dấu `failed` khi có bằng chứng thất bại, đưa ra next action nếu biết. Không giả định recipient đã nhận.
- **Timeout hoặc không rõ kết quả:** trạng thái `unknown`, không tự gửi lại tạo bản sao. Retry dùng cùng correlation/idempotency identity hoặc tạo lần gửi được liên kết và giữ lịch sử.
- **Message trùng/lệch thứ tự:** khử trùng theo định danh ổn định; giữ event đến muộn trong lịch sử nhưng không cho event cũ lùi trạng thái mới hơn.
- **Recipient không còn hợp lệ hoặc session đã kết thúc:** ghi nhận lỗi/unknown cùng context; không âm thầm chuyển message sang agent khác.
- **Approval/quyền:** message yêu cầu hành động destructive hoặc ngoài workspace được grant phải đi qua MOD-09; gửi request không phải approval và không cho phép thực thi.
- **Recovery:** MOD-16 đồng bộ lại message/event theo ID và evidence. Khi không thể xác minh nhận/gửi, tiếp tục hiển thị `unknown`; người dùng quyết định xử lý tiếp thay vì tuyên bố handoff đã hoàn tất.

## 8. Tiêu chí nghiệm thu

```gherkin
Given contributor có task và run hợp lệ
When contributor gửi một report tới owner
Then message có ID ổn định, sender/recipient, timestamp, loại, liên kết task/run và trạng thái gửi dựa trên bằng chứng

Given message đã được tạo nhưng chưa có xác nhận nhận
When người dùng xem message
Then message không hiển thị received hoặc read

Given contributor gửi handoff với summary, artifact và next action nhưng chưa có decisions
When owner mở handoff
Then các trường có dữ liệu được liên kết và decisions hiển thị là chưa cung cấp, không được bịa

Given recipient không hợp lệ hoặc việc gửi timeout
When hệ thống không nhận được bằng chứng kết quả
Then message hiển thị failed hoặc unknown theo evidence và không được báo đã nhận

Given nội dung message nói “task completed” nhưng chưa có bằng chứng acceptance criteria
When owner hoặc reviewer gửi report
Then task/run không chuyển completed chỉ dựa trên nội dung message
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-02 Agent Registry, MOD-04 Task Management, MOD-05 Session & Terminal; tích hợp MOD-07, MOD-09 và MOD-16.
- Định dạng payload/giới hạn kích thước, chính sách lưu giữ message và transport-specific delivery semantics được xác định trong plan. Không giả định “đã đọc”, bảo đảm exactly-once qua transport, hay tự động phân công lại.
