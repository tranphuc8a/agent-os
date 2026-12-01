# MOD-05 — Session & Terminal

## 1. Mục đích và giá trị người dùng

Session & Terminal quản lý phiên tương tác với runtime/agent, hiển thị output và lỗi, liên kết session với project/task và phân biệt session khỏi agent/task/run.

## 2. Phạm vi và mức ưu tiên

**MOD-05; P0; điều khiển riêng runtime tùy capability.**

- Trong phạm vi P0: tạo, xem, tiếp tục khi runtime hỗ trợ, kết thúc, đổi tên, lưu trữ session; liên kết project/task/agent; output/lỗi/runtime; trạng thái session tách biệt; capability-dependent control.
- P1: fork, pause/resume runtime hoặc tính năng đặc thù nếu adapter xác nhận.
- Ngoài phạm vi: suy ra capability hay thành công từ terminal text; tự tạo task/run; thay đổi quyền runtime.

## 3. Vai trò người dùng và quan hệ module

- Vai trò: người dùng tương tác với một session trên máy cá nhân.
- Quan hệ: MOD-01 cung cấp capability/runtime; MOD-02 cung cấp agent; MOD-03 project; MOD-04 task; MOD-08/15 quan sát và hiển thị; MOD-16 recovery/realtime.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Runtime đã registered/ready; agent/project/task liên quan tồn tại nếu được liên kết; người dùng xác nhận run khi bắt đầu.

**Luồng chính:**
1. Người dùng tạo session từ runtime và agent/project/task tùy chọn.
2. Session khởi động chỉ nếu runtime xác nhận capability `start`; output được hiển thị theo bằng chứng runtime.
3. Session hiển thị trạng thái riêng, thời gian hoạt động/output/lỗi/runtime và link tới agent/project/task/run nếu có.
4. Người dùng có thể xem, đổi tên, tiếp tục khi runtime hỗ trợ, kết thúc bằng capability `stop`, hoặc lưu trữ.
5. Khi runtime không hỗ trợ pause/fork/continue, hệ thống nêu giới hạn thay vì cung cấp hành động giả.
6. Gián đoạn/reconnect được hiển thị; trạng thái không xác minh không được coi là completed.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| SS-001 | P0 | Cho phép tạo, xem, tiếp tục khi hỗ trợ, kết thúc, đổi tên và lưu trữ session. | FR-004 |
| SS-002 | P0 | Liên kết session với agent, project và task nếu có; cho phép không liên kết khi chưa có ngữ cảnh. | FR-005 |
| SS-003 | P0 | Hiển thị trạng thái session, hoạt động gần nhất, output, lỗi và runtime tương ứng. | FR-006 |
| SS-004 | P0 | Phân biệt rõ trạng thái session với trạng thái agent, task và run; thay đổi chỉ dựa trên event/bằng chứng. | FR-007 |
| SS-005 | P0 | Với runtime hỗ trợ, gửi chỉ dẫn bổ sung tới agent/run; nếu không hỗ trợ, nêu giới hạn rõ ràng. | FR-038 |
| SS-006 | P0 | Cho phép mở session liên quan từ trạng thái từng agent ở canvas/timeline. | FR-039 |
| SS-007 | P1 | Fork/pause/resume runtime hoặc tính năng đặc thù chỉ được hiển thị nếu adapter xác nhận capability. | FR-008 |
| SS-008 | P0 | Baseline điều khiển gồm start/output/stop; không quảng bá capability khác ngoài bằng chứng capability. | FR-002, FR-004 |
| SS-009 | P0 | Khi realtime mất kết nối, session/status hiển thị disconnected và đồng bộ lại khi kết nối phục hồi. | FR-006 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Session tối thiểu: `created`, `starting`, `running`, `waiting`, `ended`, `archived`, `disconnected`, `unknown`, `error`.
- Agent/task/run có trạng thái riêng; UI không dùng nội dung terminal để suy ra trạng thái task/run.
- Output hiển thị theo phiên tải giới hạn; không tải toàn output không giới hạn.
- State có thời điểm, nguồn event và runtime; stop thành công chỉ sau bằng chứng runtime xác nhận.
- Continue/resume P0 chỉ khi runtime xác nhận khả năng; P1 capability ngoài baseline phải disabled/unknown kèm lý do.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Runtime không sẵn sàng: không tạo session running; đưa session vào `error/unknown` và nêu runtime/capability.
- Start/output/stop lỗi: hiển thị thời điểm, context, loại lỗi và next step; phân biệt retry, user action, terminal failure.
- Resume runtime không được hỗ trợ: không giả resume; hỏi người dùng tạo session mới hoặc mở session lưu trữ nếu phù hợp.
- Hành động destructive hoặc outside workspace: approval theo module quyền; terminal không tự thực thi.
- Recovery: auto-resume chỉ bước được xác định an toàn. Với bước không chắc chắn hoặc cần approval, hỏi người dùng.
- Reconnect: chỉ cập nhật bằng evidence mới; không tạo event/message trùng; state unknown không đổi thành completed.

## 8. Tiêu chí nghiệm thu

```gherkin
Given runtime đã xác minh start và người dùng đã xác nhận
When người dùng tạo session gắn agent/project/task
Then session ở trạng thái starting/running theo bằng chứng và hiển thị liên kết tương ứng

Given runtime xác minh stop nhưng không xác minh resume
When người dùng xem session
Then stop khả dụng, resume không được coi là thành công và bị vô hiệu hóa hoặc nêu giới hạn

Given session đang running nhưng kết nối realtime bị mất
When người dùng xem ứng dụng
Then session hiển thị disconnected/unknown kèm thời điểm và trạng thái không được suy ra completed

Given kết nối phục hồi
When hệ thống nhận trạng thái mới nhất
Then UI đồng bộ state và không tạo bản ghi trùng cho event có cùng định danh

Given terminal chỉ in một dòng có từ completed
When runtime không cung cấp event xác nhận
Then task/run không chuyển completed; session chỉ hiển thị output mà không suy diễn state
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-01–MOD-04, MOD-08/15/16.
- Chi tiết adapter, protocol tiếp tục session và fork P1 để xác minh capability trong plan; không hứa capability runtime ngoài baseline.
