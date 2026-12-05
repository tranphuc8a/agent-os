# Chính sách bảo mật

Agent OS chạy cục bộ và điều khiển tiến trình/tệp trên máy người dùng, nên lỗ hổng bảo mật được xử lý nghiêm túc.

## Báo cáo lỗ hổng
Vui lòng **không** mở issue công khai. Dùng [báo cáo bảo mật riêng của GitHub](../../security/advisories/new) (Security → Report a vulnerability). Hãy nêu phiên bản/commit, các bước tái hiện và tác động dự kiến.

## Phạm vi
Trong phạm vi: bỏ qua kiểm tra Host/Origin/CSRF, truy cập workspace ngoài phạm vi, thực thi lệnh ngoài ý muốn, lộ bí mật qua API, log hoặc event.
Ngoài phạm vi: lỗ hổng của runtime CLI bên thứ ba (Claude Code, Gemini CLI) — hãy báo cho nhà cung cấp tương ứng.
