# MOD-12 — Usage Analytics

## 1. Mục đích và giá trị người dùng

Usage Analytics ghi nhận mức sử dụng mà runtime/provider cung cấp và phân biệt rõ nguồn, độ tin cậy và loại giá trị. Người dùng không thấy estimate như measurement chính thức và có thể truy ngược mỗi giá trị tới entity nguồn.

## 2. Phạm vi và mức ưu tiên

**MOD-12; P0 cho ghi nhận và phân loại usage; phân nhóm chi tiết và budget/alert là P1.**

- **P0:** ghi nhận usage được runtime/provider cung cấp; provenance/source/confidence; trạng thái reported, estimated hoặc unavailable; xử lý thiếu/mâu thuẫn.
- **P1:** xem theo thời gian, provider, runtime, model, agent, session, task, project và run (FR-051); ngân sách/cảnh báo cấp project/run/agent (FR-052).
- Ngoài phạm vi: cam kết token/chi phí chính xác khi runtime không cung cấp; cộng loại usage thành một số không phân biệt; truy xuất billing/cloud thay provider evidence.
- Ràng buộc nền tảng: local-first một người dùng; Linux/Windows trước, macOS sau kiểm chứng.

## 3. Vai trò và quan hệ module

- **Người dùng:** xem usage, provenance và cảnh báo P1; đặt budget P1 chỉ khi provider/runtime evidence hỗ trợ.
- **Runtime/provider:** nguồn được label reported hoặc estimated; không có source hoặc evidence thì unavailable.
- **Quan hệ module:** MOD-01 cung cấp runtime; MOD-05/07 cung cấp session/run/task context; MOD-08 hiển thị timeline; MOD-16 lưu và đồng bộ records.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Runtime/provider metadata biết nguồn; entity usage được liên kết; giá trị có timestamp và unit/type khi có.

**Luồng chính:**
1. Hệ thống nhận usage record hoặc xác định không có usage evidence.
2. Gán classification reported/estimated/unavailable và provenance source, confidence, thời điểm, unit và entity liên quan.
3. Không gộp reported/estimated thành tổng chính thức; giá trị không unit/không source được unavailable.
4. P0 hiển thị usage cốt lõi theo report cuối run nếu runtime cung cấp; thiếu dữ liệu nêu unavailable.
5. P1 cho phép phân nhóm theo entity/time hoặc cảnh báo/budget chỉ khi triển khai; không suy ra cost chính xác.
6. Khi nguồn mâu thuẫn, giữ các record riêng và nêu reconciliation trạng thái, không overwrite bằng số duy nhất.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| UA-001 | P0 | Ghi nhận usage khi runtime/provider cung cấp; lưu source, timestamp, unit/type và confidence. | FR-049 |
| UA-002 | P0 | Mỗi giá trị hiển thị trạng thái reported, estimated hoặc unavailable; không gộp thành số official không phân biệt. | FR-050 |
| UA-003 | P0 | Khi source không cung cấp hoặc record thiếu, hiển thị unavailable thay vì 0 hoặc estimate ngầm. | FR-049, FR-050 |
| UA-004 | P0 | Không coi estimated là reported hoặc chi phí chính thức; nêu rõ phương pháp ước tính khi evidence có. | FR-049, FR-050 |
| UA-005 | P0 | Liên kết usage record tới run/session/task/project/agent khi context tồn tại; không tự tạo entity hoặc attribution. | FR-049 |
| UA-006 | P1 | Cho phép xem usage theo time/provider/runtime/model/agent/session/task/project/run sau khi tính năng triển khai. | FR-051 |
| UA-007 | P1 | Cho phép budget/threshold cấp project/run/agent và cảnh báo P1 nếu có evidence; không biến warning thành measurement. | FR-052 |
| UA-008 | P0 | Xử lý record trùng/mâu thuẫn bằng provenance/reconciliation; không chọn 0/1 số làm truth ngầm. | FR-049, FR-050 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Usage classification: `reported`, `estimated`, `unavailable`.
- Reported chỉ khi runtime/provider xác nhận value/source; estimated có methodology/source khi biết; unavailable không có value hợp lệ.
- Record tối thiểu source, timestamp, unit/type, confidence/classification và entity liên kết khi có.
- Tổng P0/P1 không cộng reported và estimated như cùng sự kiện trừ khi UI hiển thị rõ từng loại và methodology.
- Time-window aggregation dùng evidence records; dữ liệu bị thiếu không được fill bằng 0.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Runtime không trả usage: unavailable; không suy ra 0 từ absence.
- Estimate không có methodology: được label estimated nhưng không gọi chính xác hoặc official; provenance giữ missing.
- Record trùng: deduplicate theo source/record ID; khác source mâu thuẫn giữ và reconciliation unknown.
- Source bị xóa/không truy cập: record đã lưu còn xem provenance; source unavailable được cập nhật.
- P1 budget vượt threshold: cảnh báo, không chặn run trừ khi MOD-09/07 policy xác nhận.
- Recovery: replay usage records theo ID không tạo duplicate; không hứa tổng đã đồng bộ nếu nguồn thiếu.

## 8. Tiêu chí nghiệm thu

```gherkin
Given runtime cung cấp usage record với source và unit
When record được lưu
Then record hiển thị reported cùng provenance/confidence và entity links khi có

Given runtime không cung cấp usage
When người dùng xem run cuối
Then usage hiển thị unavailable và không hiển thị 0 hoặc estimate ngầm

Given hệ thống phải suy ra một estimate
When estimate được hiển thị
Then nó được label estimated và methodology/source được nêu khi biết

Given hai nguồn usage cung cấp giá trị khác nhau
When người dùng xem usage
Then các giá trị giữ provenance riêng và reconciliation trạng thái rõ, không che mâu thuẫn

Given P1 grouping chưa triển khai
When người dùng xem analytics
Then không coi grouping chi tiết là MVP required

Given P1 budget feature chưa được cung cấp
When người dùng yêu cầu budget
Then không nhầm budget với capability P0 hoặc claim cảnh báo đã hoạt động
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-01, MOD-05, MOD-07, MOD-08 và MOD-16.
- P1 grouping/budget details để plan; P1 không nâng vào MVP.
- Unit/currency, retention, aggregation window và estimate methodology chỉ theo provider evidence; không invent official measurement.
