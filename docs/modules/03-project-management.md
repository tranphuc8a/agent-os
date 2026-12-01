# MOD-03 — Project Management

## 1. Mục đích và giá trị người dùng

Project Management tổ chức một phạm vi công việc trên máy cá nhân, xác định workspace được phép và liên kết project với task, agent, workflow, session, run và artifact.

## 2. Phạm vi và mức ưu tiên

**MOD-03; P0.**

- Trong phạm vi: tạo/sửa/lưu trữ/tìm project; workspace path hoặc phạm vi tương đương; metadata; trạng thái đường dẫn không hợp lệ hoặc không truy cập; liên kết tài nguyên.
- Quy tắc workspace: truy cập trong workspace được phép trong dự án; hành động phá hủy hoặc vượt workspace cần approval.
- Ngoài phạm vi: quản lý quyền chi tiết P1, đồng bộ cloud và kho lưu trữ từ xa, trừ khi được module quyền approve.

## 3. Vai trò người dùng và quan hệ module

- Vai trò: người dùng máy cá nhân sở hữu và tổ chức project.
- Quan hệ: MOD-04/05/07/14 liên kết task, session, run và artifact; MOD-09 xác thực workspace và approval; MOD-16 lưu trạng thái/lịch sử.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Người dùng có quyền đọc workspace trên Ubuntu/Linux hoặc Windows; project mới được đặt tên và chọn workspace hợp lệ.

**Luồng chính:**
1. Người dùng tạo project với tên, workspace path hoặc phạm vi tương đương và metadata.
2. Hệ thống kiểm tra workspace tồn tại, là thư mục được truy cập và nằm trong phạm vi đang cho phép.
3. Người dùng có thể sửa metadata/workspace, lưu trữ project hoặc tìm project theo thông tin đã lưu.
4. Project hiển thị liên kết đến tài nguyên tồn tại: task, agent, workflow, session, run và artifact.
5. Người dùng chỉ truy cập tài nguyên trong workspace đã grant; hành động ngoài workspace hoặc phá hủy dừng để approval.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| PR-001 | P0 | Cho phép tạo, sửa, lưu trữ và tìm project bằng tên/metadata đã lưu. | FR-015 |
| PR-002 | P0 | Project có workspace path hoặc phạm vi làm việc tương đương và metadata cần thiết để nhận diện. | FR-016 |
| PR-003 | P0 | Liên kết project với task, agent, workflow, session, run và artifact khi tài nguyên tương ứng tồn tại. | FR-016 |
| PR-004 | P0 | Kiểm tra workspace tồn tại và người dùng có quyền truy cập trước khi cho phép liên kết hoạt động vào project. | FR-016, FR-041 |
| PR-005 | P0 | Hiển thị `invalid`, `inaccessible`, `outside granted scope` hoặc `available` dựa trên bằng chứng truy cập. | FR-041 |
| PR-006 | P0 | Hành động trong workspace được áp dụng theo quy tắc cấp quyền; hành động destructive hoặc ngoài workspace yêu cầu approval. | FR-041 |
| PR-007 | P0 | Không tự di chuyển workspace, tạo đường dẫn thay thế hoặc mở rộng phạm vi truy cập ngầm. | FR-041 |
| PR-008 | P0 | Lưu project, metadata và liên kết sau khi thao tác được xác nhận thành công. | FR-015, FR-016 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Project có trạng thái `draft`, `active`, `archived` và `invalid workspace` khi bằng chứng hiện tại không còn hợp lệ.
- Dữ liệu chính: tên, workspace/scope, metadata, liên kết và thời điểm tạo/cập nhật/lưu trữ.
- Đường dẫn phải rõ ràng trên nền tảng hiện tại; nếu đã đổi vị trí, không tự tạo project mới mà cảnh báo workspace không truy cập.
- Lưu trữ project không xóa task, session, run hoặc artifact liên kết.
- Tìm kiếm P0 dựa trên metadata/tên đã lưu; tìm kiếm lịch sử nâng cao P1 thuộc module khác.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Workspace không tồn tại: project có thể được lưu nhưng trạng thái `invalid`; không cho run mới dùng workspace đó.
- Không có quyền đọc/ghi: hiển thị `inaccessible`, nguyên nhân đã biết và bước người dùng xử lý.
- Workspace nằm ngoài phạm vi: block truy cập tự động; yêu cầu approval hoặc thu hẹp project.
- Hành động destructive (ví dụ xóa/sửa nội dung quan trọng): nêu đối tượng, hậu quả và yêu cầu approval trước thực thi.
- Project bị xóa ngoài ứng dụng: lần khởi động/làm mới tiếp theo xác minh lại và đánh dấu trạng thái, không giả định dữ liệu còn.
- Khôi phục: chỉ tải lại liên kết/bằng chứng đã lưu; không auto-run hay thay workspace sau restart.

## 8. Tiêu chí nghiệm thu

```gherkin
Given người dùng chọn một thư mục tồn tại mà họ có quyền truy cập
When người dùng tạo project
Then project được lưu với workspace và metadata, liên kết tài nguyên có thể được thêm hoặc mở

Given workspace đã được xóa
When người dùng mở project
Then project hiển thị invalid workspace và không khởi chạy agent trong workspace đó

Given người dùng không có quyền truy cập workspace
When project được truy vấn
Then project hiển thị inaccessible kèm ngữ cảnh và không thực thi hành động

Given agent yêu cầu đọc hoặc sửa một tệp ngoài workspace đã grant
When hành động được yêu cầu
Then hệ thống dừng và yêu cầu approval thay vì thực thi ngầm

Given người dùng lưu trữ một project
When họ xem dữ liệu liên kết
Then project chuyển archived nhưng task/session/run/artifact liên kết vẫn truy vết được
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-09 cho approval/quyền, MOD-16 cho lưu trữ và khôi phục.
- Đường dẫn chuẩn hóa và đồng bộ workspace qua nhiều máy là quyết định triển khai trong plan; không thay đổi nghĩa FR.
