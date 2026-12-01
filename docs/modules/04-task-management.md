# MOD-04 — Task Management

## 1. Mục đích và giá trị người dùng

Task Management cho phép chia mục tiêu thành công việc có trạng thái, ưu tiên, owner/contributor/reviewer, tiêu chí nghiệm thu và dependency rõ ràng.

## 2. Phạm vi và mức ưu tiên

**MOD-04; P0.**

- Trong phạm vi: task, trạng thái, ưu tiên, vai trò owner/contributor/reviewer, dependency DAG, chu trình, prerequisites thất bại/bị chặn, điều kiện hoàn tất theo bằng chứng.
- Trong P0: task owner/contributor/reviewer và acceptance criteria.
- Ngoài phạm vi: dynamic orchestration P1, bảng cộng tác nâng cao P1 và quản lý artifact P1; các capability này không được làm tiêu chí MVP module.

## 3. Vai trò người dùng và quan hệ module

- Vai trò: người dùng sở hữu project và task; owner/contributor/reviewer là agent được gán vai trò.
- Quan hệ: task thuộc project; MOD-05 session gắn task; MOD-07 điều phối run và kiểm tra dependency; MOD-16 ghi lỗi/khôi phục.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Project tồn tại; người dùng xác định task và tiêu chí nghiệm thu; danh sách agent/task tham chiếu hợp lệ.

**Luồng chính:**
1. Người dùng tạo task, đặt trạng thái ban đầu, ưu tiên, owner và contributor/reviewer khi có.
2. Người dùng khai báo acceptance criteria và dependency bắt buộc tùy chọn.
3. Hệ thống kiểm tra dependency là DAG; từ chối chu trình/cyclic và hiển thị các task tạo vòng.
4. Khi dependency được thỏa mãn, task có thể sang trạng thái chạy hoặc waiting theo run/workflow.
5. Task không thể chuyển `completed` cho đến khi mọi acceptance criteria bắt buộc có bằng chứng xác minh được lưu; dependency failed/unmet làm dependent chuyển `blocked`.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| TK-001 | P0 | Cho phép tạo và quản lý task với trạng thái, ưu tiên, dependency và tiêu chí nghiệm thu. | FR-017 |
| TK-002 | P0 | Ngăn chuyển task sang completed khi acceptance criteria chưa được xác minh. | FR-017 |
| TK-003 | P0 | Dependency bắt buộc phải thỏa mãn; failed/unmet prerequisite làm dependent bị blocked và nêu nguyên nhân. | FR-018, FR-025 |
| TK-004 | P0 | Kiểm tra DAG dependency và từ chối/cảnh báo chu trình, không tạo task chạy theo dependency vòng. | FR-017, FR-025 |
| TK-005 | P0 | Hỗ trợ một owner và nhiều contributor/reviewer; mỗi vai trò được hiển thị tách biệt. | FR-019 |
| TK-006 | P0 | Cập nhật trạng thái dựa trên event/bằng chứng thực tế; không suy ra completed chỉ từ terminal. | FR-017, FR-018 |
| TK-007 | P0 | Khi task chuyển trạng thái, ghi thời điểm, nguồn và task/agent/run liên quan nếu có. | FR-017 |
| TK-008 | P0 | Cho phép dependency được đánh giá lại sau retry/recovery; retry không âm thầm thay terminal state. | FR-018, FR-025 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Task tối thiểu: `pending`, `running`, `waiting`, `blocked`, `failed`, `completed`, `cancelled`, `awaiting approval`, `paused` khi phù hợp.
- Không được chuyển terminal `completed/failed/cancelled` thành trạng thái khác mà không tạo attempt/lịch sử mới.
- Acceptance criteria phải có trạng thái xác minh và bằng chứng; không thể chỉ ghi “đã xong” vì terminal tự do.
- Dependency chỉ được gọi thỏa mãn khi prerequisite completed và criteria liên quan được xác minh nếu quy định.
- Cycle: mọi cạnh tạo ra chu trình làm thay đổi dependency bị từ chối; không lưu cấu hình cycle như hợp lệ.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Prerequisite failed: dependent `blocked/failed` theo chính sách run nhưng không tự completed.
- Prerequisite unmet/pending: dependent `blocked` hoặc `pending`, nêu prerequisite còn thiếu.
- Acceptance chưa xác minh: task không completed; giữ `running/waiting/blocked` theo bằng chứng.
- Cập nhật dependency sau task đã bắt đầu: không âm thầm thay run; chỉ áp dụng cho lần định tuyến mới hoặc hiển thị cần xác nhận.
- Khôi phục: task recovery chỉ auto-resume bước được xác định an toàn; bước không rõ/rủi ro/destructive phải hỏi người dùng.
- Terminal state không được tự đổi do reconnect/retry; retry tạo attempt mới hoặc lịch sử thử lại.

## 8. Tiêu chí nghiệm thu

```gherkin
Given một task có hai acceptance criteria bắt buộc
When một criterion chưa có bằng chứng xác minh
Then task không chuyển completed và UI nêu criterion còn thiếu

Given task A phụ thuộc task B
When task B failed
Then task A chuyển/giữ blocked và hiển thị task B cùng nguyên nhân failure

Given người dùng thêm dependency từ task A tới task B rồi quay lại tới task A
When hệ thống kiểm tra DAG
Then cấu hình cycle bị từ chối và chỉ ra các task trong vòng

Given task có owner, contributors và reviewers
When người dùng xem task
Then owner và từng contributor/reviewer được hiển thị bằng vai trò tương ứng

Given ứng dụng khởi động lại trong task đang chạy
When trạng thái chưa thể xác minh
Then task được hiển thị unknown/blocked/cần xử lý thay vì completed
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-03 và MOD-07; MOD-16 cung cấp recovery/evidence.
- Concurrency/retry là cấu hình run ở later modules; task module không tự đặt giới hạn hoặc fake success.
