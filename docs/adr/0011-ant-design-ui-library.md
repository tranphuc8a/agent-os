# 11. Dùng Ant Design (v6) làm thư viện UI chung

- Status: accepted (owner chọn Ant Design và cho phép thêm thư viện, 2026-12-05)
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
- UI Slice A tự viết bằng CSS thuần (`src/client/app/app.css`, ~420 dòng): owner đánh giá bố cục lộn xộn, phần tử to và vỡ dòng, chen chúc, thiếu chuyên nghiệp; yêu cầu ưu tiên responsive.
- Plan Slice E đã dành chỗ "chốt thư viện UI chung". React 19, Vite 8, TypeScript strict; canvas dùng React Flow (ADR 0006), độc lập với thư viện UI.
- CSP hiện tại `default-src 'self'` (`src/server/http/app.ts`) chặn thẻ `<style>` chèn lúc chạy. Ant Design dùng CSS-in-JS nên cần cơ chế cho phép style hợp lệ.
- Ràng buộc sản phẩm: trạng thái luôn có nhãn chữ, a11y bàn phím/aria, giao diện tiếng Việt.

## Decision
We will dùng `antd` v6 (MIT, hỗ trợ React 19) cùng `@ant-design/icons` làm thư viện component chung, cấu hình `ConfigProvider` với locale `vi_VN` và theme token một nơi; CSP chuyển sang `style-src 'self' 'nonce-<mỗi response>'` với nonce do server sinh cho `index.html` và truyền vào `ConfigProvider` (`csp.nonce`), không dùng `'unsafe-inline'`.

## Options considered
1. **Ant Design (chọn)**: bộ component đầy đủ cho ứng dụng quản trị (Layout/Menu/Drawer/Table/Form/Modal/Descriptions…), responsive grid, a11y tốt, locale vi; chi phí là bundle lớn hơn (giảm bằng import theo module + tách chunk theo route) và cần nonce CSP.
2. **Tự làm token + component CSS**: không thêm dependency nhưng owner đã nêu vấn đề chất lượng; tự xây Table/Form/Modal/Menu responsive tốn nhiều công và dễ sai a11y.
3. **Radix/headless + CSS riêng**: a11y tốt nhưng vẫn phải tự thiết kế toàn bộ giao diện.
4. **Giữ nguyên**: không giải quyết vấn đề owner nêu.

## Consequences
- Positive: giao diện nhất quán, responsive có sẵn, ít mã tự viết, a11y của component nền tảng; theme token đổi một chỗ (mở đường dark/light P1).
- Negative / cost: bundle tăng; phải tách code theo route (lazy) và giữ cảnh báo kích thước có kiểm soát; server phục vụ `index.html` động để chèn nonce; phụ thuộc vòng đời antd (Dependabot, dependency-review phải xanh).
- Follow-ups / how to revisit: xem lại nếu bundle ban đầu > ~700 kB gzip sau tách chunk, nếu CSP nonce gây lỗi không khắc phục được, hoặc antd đổi giấy phép. Trang mới bắt buộc dùng component antd + wrapper chung trong `src/client/ui/`.

## Evidence
- `src/server/http/app.ts` (CSP hiện tại), `src/client/app/app.css`, yêu cầu owner 2026-12-05, `npm view antd` (v6.7.2, MIT, peer react >=18).
