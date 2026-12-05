# 4. Mô hình phiên cục bộ, Origin và CSRF

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
Chỉ bind loopback là chưa đủ: trang web độc hại trên máy người dùng có thể gọi `127.0.0.1` (CSRF, DNS rebinding). Thiết kế yêu cầu kiểm tra Host/Origin, không CORS rộng, và một cơ chế local-session/bootstrap do plan chọn.

## Decision
We will: (1) bind chỉ `127.0.0.1`/`::1`, host không cấu hình được ra ngoài loopback; (2) allow-list header `Host` (`127.0.0.1:<port>`, `localhost:<port>`) chống DNS rebinding; (3) từ chối request thay đổi trạng thái có `Origin` khác origin của app; (4) mỗi lần khởi động tạo **token bootstrap ngẫu nhiên** in ra console/URL mở trình duyệt một lần, đổi lấy cookie `HttpOnly; SameSite=Strict` và một CSRF token gửi qua header cho mọi request ghi; (5) không bật CORS.

## Options considered
1. **Token bootstrap + cookie + CSRF header (chọn)**: chặn website ngoài và tiến trình không biết token. Cost: bước mở URL có token lần đầu.
2. **Chỉ Host/Origin check**: đơn giản nhưng tiến trình cục bộ khác gọi API được.
3. **Không xác thực (chỉ loopback)**: trái nguyên tắc thiết kế.

## Consequences
- Positive: nhiều lớp bảo vệ, kiểm thử được bằng `fastify.inject`.
- Negative / cost: thêm bước bootstrap trong launcher; token không lưu đĩa nên mỗi lần khởi động tạo phiên mới.
- Revisit khi: có yêu cầu truy cập từ xa/đa người dùng (ngoài MVP, cần ADR mới).

## Evidence
- `docs/design/architecture.md` (Security and workspace invariants); scaffold Phase 0 đã có kiểm tra Host/Origin, token/CSRF làm ở Phase 1.
