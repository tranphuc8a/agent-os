# MOD-13 — Memory & Context

## 1. Mục đích và giá trị người dùng

Memory & Context quản lý nguồn nhớ theo phạm vi và kiểm soát context đưa vào agent, để người dùng hiểu nguồn gì được dùng, nguồn nào thiếu và context có bị giới hạn hay không.

## 2. Phạm vi và mức ưu tiên

**MOD-13; P1 theo FR-054–FR-055.**

- P1: memory global/project/agent/workflow/task/session; source provenance; source selection theo task; giới hạn context; nguồn gốc/độ mới; content conflict; không có source phù hợp.
- Không thuộc MVP acceptance. Không tự tạo memory/assumption như evidence hoặc thay task/agent context authority.
- Ngoài phạm vi: retrieval implementation, long-term model training, quyền storage thay MOD-09 hoặc điều phối agent thay MOD-07.

## 3. Vai trò và quan hệ module

- **Người dùng:** xem, kích hoạt/loại bỏ memory và context sources theo phạm vi (nếu tính năng P1 triển khai).
- **Agent:** nhận context giới hạn theo task, không nhận toàn bộ project history không được chọn.
- **Quan hệ module:** MOD-02 agent config; MOD-04 task scope; MOD-06 handoff/message; MOD-07 run snapshot; MOD-09 permission; MOD-08 provenance display; MOD-16 persistence.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Task/run/context scope tồn tại; memory record có source và timestamp; permission cho scope/source đã xác minh.

**Luồng chính:**
1. Hệ thống liệt kê memory/context candidates theo scope global/project/agent/workflow/task/session.
2. Chọn nguồn phù hợp cho task, áp dụng giới hạn context do người dùng đặt hoặc không đưa P1 vào MVP.
3. Ghi provenance và độ mới của mỗi source; hiển thị danh sách source được đưa vào.
4. Khi source conflict, giữ records riêng và nêu conflict; không merge thành fact ngầm.
5. Khi không có source phù hợp, dùng context task hiện tại có quyền hoặc báo thiếu source.
6. Thay đổi memory sau run không sửa snapshot/run/context đã nhận; recovery giữ provenance.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| MX-001 | P1 | Hỗ trợ memory theo scope global/project/agent/workflow/task/session khi triển khai. | FR-054 |
| MX-002 | P1 | Mỗi memory có source gốc, thời điểm/độ mới và trạng thái scope/availability. | FR-054 |
| MX-003 | P1 | Chọn source context theo task/run; không âm thầm thêm toàn bộ lịch sử ngoài scope. | FR-055 |
| MX-004 | P1 | Cho phép giới hạn context theo task và budget; nếu chưa có cấu hình budget, yêu cầu cấu hình thay vì tự chọn giá trị cố định. | FR-055 |
| MX-005 | P1 | Hiển thị source đã đưa vào, source bị loại và lý do không phù hợp/thiếu; không hiển thị memory không được truy cập. | FR-054, FR-055 |
| MX-006 | P1 | Xử lý nguồn mâu thuẫn hoặc cũ bằng provenance/conflict state; không lấp chỗ trống bằng inference. | FR-054 |
| MX-007 | P1 | Khi không có source phù hợp, agent nhận biết thiếu context hoặc chỉ nhận task context được xác nhận. | FR-055 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Memory: `available`, `stale`, `conflicting`, `restricted`, `deleted`, `unknown`.
- Context selection record: task/run, selected/rejected sources, reason, timestamp, budget/limit evidence.
- Provenance gắn source/entity/project/task/session/run và origin; không dùng memory record thiếu origin như evidence.
- Selection không mutate memory hoặc snapshot run; context snapshot có thể lưu để lần theo.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Source bị giới hạn/revoke: loại khỏi selection, ghi restricted; không lấy bypass.
- Memory conflict: retain both, present conflict and recency; không tự chọn winner nếu chưa có policy/user evidence.
- Context limit exceeded: truncate theo policy đã cấu hình hoặc stop handoff; báo source omitted, không claim đầy đủ.
- Stale source: label stale/old; không dùng như hiện tại trừ khi user xác nhận.
- Persistence failure: không claim memory/context saved; selection remains unknown/unsigned.
- Recovery: không auto-apply new memory to in-flight run; chỉ run mới dùng updated selection sau xác nhận.

## 8. Tiêu chí nghiệm thu

```gherkin
Given memory P1 được lưu cho project với source và timestamp
When context selection chạy
Then selected context có provenance/recency và chỉ trong scope được phép

Given task có budget/context limit
When selection vượt limit
Then hệ thống giữ giới hạn đã cấu hình và nêu source bị bỏ

Given memory source bị revoke hoặc không còn truy cập
When agent yêu cầu context
Then source bị restricted/loại khỏi selection và không được dùng ngầm

Given hai memory records mâu thuẫn
When context được tạo
Then conflict được hiển thị với hai provenance; hệ thống không merge thành fact không chứng minh

Given không có memory/source phù hợp
When agent chạy task
Then UI báo thiếu source hoặc chỉ đưa task context đã xác minh, không bịa context

Given P1 chưa được triển khai
When người dùng xem MVP
Then memory/context management không được tuyên bố là tính năng P0
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-02, MOD-04, MOD-06, MOD-07, MOD-09 và MOD-16.
- Retrieval model, retention, conflict resolution, storage và limit policy để plan xác định.
- P1 deferred; không promote vào MVP acceptance.
