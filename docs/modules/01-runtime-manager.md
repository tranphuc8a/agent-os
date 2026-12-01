# MOD-01 — Runtime Manager

## 1. Mục đích và giá trị người dùng

Runtime Manager cho người dùng một nơi duy nhất để phát hiện, đăng ký và xác minh các runtime agent được cài trên máy cá nhân. Module cung cấp bằng chứng về trạng thái sẵn sàng, phiên bản, đường dẫn và capability trước khi agent hoặc session dựa vào runtime đó.

## 2. Phạm vi và mức ưu tiên

**MOD-01; P0.** MVP phải hỗ trợ phát hiện hoặc đăng ký thủ công, kiểm tra trạng thái và capability cơ bản. Runtime Claude Code CLI và Gemini CLI là hai runtime MVP khi người dùng đã cài đặt và cấu hình hợp lệ.

- Trong phạm vi: phát hiện/đăng ký, trạng thái sẵn sàng, phiên bản/đường dẫn khi đọc được, xác minh capability và xử lý runtime không cài đặt hoặc xác thực lỗi.
- Capability MVP bắt buộc: `start`, `output`, `stop`. Các capability riêng runtime khác không được quảng bá nếu chưa được adapter xác nhận.
- Ngoài phạm vi: cài đặt package/runtime thay người dùng, dùng capability chưa xác minh, mở rộng quyền runtime ngầm và quyết định hoạt động do module khác.
- P1/P2 không được tính là tiêu chí nghiệm thu MVP của module.

## 3. Vai trò người dùng và quan hệ module

- Vai trò chính: người dùng máy cá nhân đăng ký và quản lý runtime.
- Quan hệ: cung cấp capability cho MOD-02 để từ chối hoặc cảnh báo cấu hình agent không tương thích; MOD-05 dựa vào runtime để tạo và điều khiển session; MOD-16 nhận lỗi runtime để khôi phục hoặc báo cần can thiệp.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Ứng dụng được chạy trên Ubuntu/Linux hoặc Windows; người dùng có quyền đọc cài đặt/runtime tương ứng.

**Luồng chính:**
1. Người dùng yêu cầu phát hiện runtime hoặc đăng ký đường dẫn/runtime thủ công.
2. Runtime Manager xác định runtime có thể truy cập, đọc trạng thái xác thực cơ bản, phiên bản và đường dẫn nếu có bằng chứng.
3. Hệ thống kiểm tra baseline capability `start`, `output`, `stop` và ghi rõ `supported`, `unsupported` hoặc `unknown` cho từng capability.
4. Người dùng xem runtime trong trạng thái `ready`, `configured`, `not installed`, `authentication required`, `unknown` hoặc `error`; module không suy ra thành công.
5. Khi runtime hợp lệ, agent/session có thể chọn runtime đó; nếu không, hệ thống nêu giới hạn và không cho khởi chạy bằng capability chưa xác minh.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| RM-001 | P0 | Cho phép phát hiện runtime từ môi trường hoặc đăng ký thủ công; ghi rõ nguồn phát hiện và bằng chứng đã đọc. | FR-001 |
| RM-002 | P0 | Hiển thị trạng thái sẵn sàng, phiên bản và đường dẫn khi dữ liệu được xác minh; không bịa hoặc suy đoán dữ liệu thiếu. | FR-001 |
| RM-003 | P0 | Xác minh capability riêng lẻ; capability chưa chứng minh phải là `unknown`, không được hiện như hỗ trợ. | FR-002 |
| RM-004 | P0 | Baseline capability cho mỗi runtime được định nghĩa gồm `start`, `output`, `stop`; trạng thái thành công chỉ xuất hiện sau bằng chứng tương ứng. | FR-002 |
| RM-005 | P0 | Hỗ trợ Claude Code CLI và Gemini CLI khi người dùng đã cài đặt và xác thực hợp lệ. | FR-003 |
| RM-006 | P0 | Xác nhận không cài đặt, xác thực/chứng thực thiếu hoặc lỗi truy cập bằng thông báo có context và bước tiếp theo. | FR-001, FR-003 |
| RM-007 | P0 | Khi chỉnh sửa đăng ký hoặc xác minh lại, giữ lịch sử thay đổi trạng thái và thời điểm kiểm tra. | FR-001 |
| RM-008 | P0 | Cung cấp kết quả capability cho MOD-02 để kiểm tra tính tương thích cấu hình agent. | FR-012 |

**IDs RM không thay thế hoặc không nâng P1/P2 thành P0.** Tất cả yêu cầu trên là P0.

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Runtime có thể ở: `discovered`, `registered`, `ready`, `not installed`, `authentication required`, `unknown`, `error`, `disabled`.
- Capability có thể ở: `supported`, `unsupported`, `unknown`; không infer `supported` chỉ từ tên/runtime.
- Dữ liệu hiển thị: tên/định danh, nguồn phát hiện, đường dẫn khi có, phiên bản khi xác minh, trạng thái, danh sách capability và thời điểm kiểm tra.
- Không hiển thị “đã sẵn sàng” khi runtime chưa xác thực hoặc capability baseline chưa được kiểm tra.
- Cài đặt và xác thực nằm ngoài workspace không được tự động thay đổi nếu chưa có sự đồng ý phù hợp.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Runtime không cài đặt: giữ đăng ký nếu người dùng đã đặt thủ công và hiển thị không khả dụng; không tự cài.
- Đường dẫn sai hoặc không truy cập: xác nhận `error/unknown`, nêu đường dẫn và hành động kiểm tra.
- Xác thực thiếu/hết hạn: chuyển sang `authentication required`; không coi là runtime đã sẵn sàng.
- Capability kiểm tra thất bại: từng capability chuyển `unknown` hoặc `unsupported` theo bằng chứng; không lật thành “unsupported” nếu lỗi là kết nối.
- Runtime hỗ trợ một số capability riêng runtime: chỉ hiển thị sau kiểm tra capability; không thêm vào baseline MVP mặc định.
- Trong khôi phục, thử reconnect/chạy kiểm tra lại an toàn. Không auto-start nếu người dùng chưa xác nhận run hoặc không có bằng chứng runtime còn sẵn sàng.

## 8. Tiêu chí nghiệm thu

```gherkin
Given Claude Code CLI đã được cài đặt và cấu hình hợp lệ
When người dùng yêu cầu phát hiện runtime
Then runtime được hiển thị với trạng thái ready, phiên bản/đường dẫn khi đọc được và baseline capability đã xác minh

Given runtime chưa được xác thực nhưng phát hiện có thể truy cập file thực thi
When hệ thống kiểm tra capability
Then capability chưa chứng minh được hiển thị unknown và không có nút điều khiển nào được tuyên bố là hoạt động

Given runtime Gemini CLI chưa được cài
When người dùng xem danh sách runtime
Then hệ thống hiển thị not installed và không tự cài hoặc báo thành công

Given đường dẫn đăng ký thủ công không tồn tại
When người dùng chạy kiểm tra lại
Then runtime ở trạng thái error/unknown kèm đường dẫn và bước kiểm tra
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-02, MOD-05, MOD-16.
- Chưa xác định ở task này: cơ chế phát hiện tự động theo từng hệ điều hành và cách lưu thông tin xác thực bí mật. Không bổ sung yêu cầu ngoài catalog trong module này.
