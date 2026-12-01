# MOD-08 — Observability

## 1. Mục đích và giá trị người dùng

Observability tổng hợp timeline event thực tế để người dùng theo dõi trạng thái node, agent, task, run và session, lần theo message, tool action, lỗi và artifact, đồng thời biết khi dữ liệu realtime bị gián đoạn hoặc không đầy đủ. Module cung cấp quan sát có nguồn và thời điểm, không suy luận state từ nội dung terminal.

## 2. Phạm vi và mức ưu tiên

**MOD-08; P0 cho timeline, realtime state và điều hướng ngữ cảnh; tìm kiếm/lọc lịch sử nâng cao là P1.**

- **P0:** cập nhật trạng thái theo event thực tế; timeline event/message/tool action/error/artifact trong run; trạng thái agent và liên kết session; reconnect/replay; lỗi dữ liệu thiếu hoặc lệch thứ tự; giới hạn tải/realtime theo MOD-16.
- **P1, ngoài tiêu chí nghiệm thu MVP:** tìm kiếm, lọc và xem lại run, event, task, session đã lưu (FR-040); trace/metric tìm kiếm nâng cao nếu được triển khai.
- Ngoài phạm vi: sửa trạng thái sở hữu của MOD-04/05/07/09, tạo message/approval, điều phối retry, thay capability runtime hoặc đảm bảo delivery mà không có evidence.
- Ràng buộc nền tảng: phiền bản đầu giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân; Ubuntu/Linux và Windows là nền tảng ban đầu, macOS bổ sung sau kiểm chứng.
- Mọi capability runtime tùy chọn phải có evidence; không hiển thị trạng thái thành công nếu chưa có bằng chứng.
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.

## 3. Vai trò người dùng và quan hệ module

- **Người dùng:** theo dõi tiến độ, mở ngữ cảnh liên quan, xử lý cảnh báo reconnect/dữ liệu thiếu và quyết định can thiệp khi cần.
- **Owner/contributor/reviewer:** xem timeline và trạng thái trách nhiệm do MOD-04/06 cung cấp; không được suy ra vai trò hoặc kết quả từ log terminal.
- **Quan hệ module:** MOD-05 cung cấp session/status/output; MOD-06 cung cấp message/handoff; MOD-07 cung cấp run/node state và plan snapshot; MOD-09 cung cấp approval state; MOD-14 cung cấp artifact provenance; MOD-16 cung cấp persistence/reconnect/replay.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Entity có định danh; event có nguồn, thời điểm hoặc sequence khi có; run/session/task liên quan tồn tại nếu được gắn; kết nối realtime hoặc snapshot ban đầu khả dụng.

**Luồng chính:**
1. Hệ thống nhận event trạng thái/event nghiệp vụ và xác định entity, nguồn, thời điểm, correlation và dữ liệu liên quan.
2. Timeline được sắp xếp theo evidence có sẵn; event trùng không tạo bản ghi hay side effect thứ hai.
3. Canvas/timeline cập nhật entity state riêng biệt theo event của state owner; terminal text không được dùng để suy ra state.
4. Người dùng xem trạng thái từng agent, mở session/task/run/message/artifact liên quan từ timeline.
5. Khi realtime gián đoạn, UI giữ state gần nhất kèm timestamp và hiện disconnected/out-of-sync; sau reconnect, replay/delta đồng bộ không lùi state mới hơn.
6. Khi dữ liệu lịch sử thiếu, tải một phần hoặc không xác minh thứ tự, UI nêu giới hạn thay vì trình bày timeline là đầy đủ.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| OB-001 | P0 | Cập nhật trạng thái node/agent/task/run theo event thực tế của module sở hữu, không suy luận chỉ từ terminal text. | FR-034 |
| OB-002 | P0 | Trình bày tối thiểu pending/running/waiting/blocked/failed/completed/cancelled/awaiting approval theo context của entity tương ứng. | FR-035 |
| OB-003 | P0 | Hiển thị timeline run gồm event, message, tool action, lỗi và artifact; mỗi mục phải có thời điểm, nguồn và liên kết ngữ cảnh khi có. | FR-036 |
| OB-004 | P0 | Cho phép mở session liên quan từ trạng thái agent hoặc mục timeline có correlation. Không suy ra session đã kết thúc nếu chỉ mất liên kết UI. | FR-039 |
| OB-005 | P0 | Khi realtime mất kết nối, giữ state xác nhận gần nhất, hiển thị disconnected/reconnect state và thời điểm gián đoạn. | FR-060 |
| OB-006 | P0 | Khi reconnect/replay, đồng bộ theo event ID và evidence; khử trùng và không âm thầm lùi state mới hơn bằng event cũ. | FR-056, FR-060 |
| OB-007 | P0 | Phân biệt state của agent, session, task, run và node; không gán completed cho thực thể chỉ vì thực thể khác đã completed. | FR-007, FR-035 |
| OB-008 | P0 | Báo rõ khi chỉ tải một phần timeline/output/history hoặc thứ tự/nguồn không thể xác minh. | FR-057 |
| OB-009 | P1 | Cung cấp tìm kiếm/lọc/xem lại run, event, task và session đã lưu khi tính năng được triển khai. | FR-040 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Event UI: timestamp, source, unique event ID, entity/correlation, loại, dữ liệu provenance và trạng thái xác minh.
- State hiển thị theo entity; mỗi transition có source/evidence. `unknown` hoặc `out of sync` không thay thế bằng state mặc định.
- Timeline có thể được phân trang hoặc giới hạn tải; phần chưa tải được ghi rõ. Reconnect không được coi là đồng bộ xong nếu chưa nhận replay/evidence reconciliation.
- Artifact/tool action chỉ hiển thị liên kết khi nguồn và ngữ cảnh có; thiếu artifact không được thay bằng tên file phỏng đoán.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- **Thiếu event nguồn:** không suy ra state; giữ unknown và nêu event/evidence còn thiếu.
- **Event trùng/lệch thứ tự:** deduplicate theo ID; thiếu ordering evidence thì đánh dấu out of sync/unknown.
- **Realtime mất:** giữ dữ liệu cuối biết, không đổi completed/failed/cancelled do mất kết nối.
- **Runtime/tool lỗi:** hiển thị state, timestamp, context và next action do nguồn cung cấp; không che lỗi bằng state tổng hợp.
- **Quyền:** timeline không mở session/artifact/action ngoài workspace hoặc quyền đã grant; chi tiết nhạy cảm chỉ hiển thị trong scope được phép. Approval/request state được lấy từ MOD-09.
- **Recovery:** MOD-16 cung cấp replay/persistence; tự động ghép timeline chỉ an toàn theo evidence. Dữ liệu không reconcile được yêu cầu người dùng xem lại.

## 8. Tiêu chí nghiệm thu

```gherkin
Given run có event chạy và terminal chỉ in ra chuỗi completed
When timeline cập nhật
Then node/task/run không chuyển completed trừ khi event/bằng chứng sở hữu xác nhận các điều kiện

Given run có message, tool action, lỗi và artifact
When người dùng mở timeline run
Then mỗi mục có nguồn, thời điểm hoặc evidence liên quan và liên kết ngữ cảnh khi tồn tại

Given realtime kết nối bị mất
When người dùng xem canvas/timeline
Then UI hiển thị disconnected với state cuối xác nhận và timestamp, không suy ra run completed

Given reconnect nhận lại event trùng và event đến trễ
When đồng bộ timeline
Then event trùng không tạo mục mới và event cũ không lùi state mới hơn

Given timeline có giới hạn tải hoặc thứ tự không xác minh
When người dùng xem dữ liệu
Then UI nêu phần dữ liệu còn thiếu/out of sync thay vì trình bày đầy đủ

Given người dùng mở status của một agent
When session liên quan tồn tại
Then người dùng có thể điều hướng tới session; agent state không được đổi thành session state

Given tính năng tìm kiếm/lọc P1 chưa được triển khai
When người dùng xem lịch sử
Then hệ thống không coi tìm kiếm nâng cao là MVP acceptance hoặc capability sẵn có
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-05–MOD-07, MOD-09, MOD-14 và MOD-16; hiển thị/UI tích hợp MOD-15 khi có.
- P1 FR-040 để lại cho plan; P1 không thuộc MVP acceptance.
- Format timeline, window realtime, giới hạn phân trang, ordering/fallback và retention chi tiết để plan xác định; không giả định technology hoặc guarantee transport.
