# Hướng dẫn UI (Ant Design) — nền tảng P2-U0

Quyết định: `docs/adr/0011-ant-design-ui-library.md`. Mã dùng chung nằm ở `src/client/ui/`; trang mới bắt buộc dùng antd + các wrapper này, không viết CSS bố cục riêng khi antd/wrapper đã có.

## Thiết lập
- Một nơi duy nhất: `ui/AppProviders.tsx` (`ConfigProvider` locale `vi_VN`, theme từ `ui/theme.ts`, `csp.nonce`). Đổi màu/bo góc/cỡ chữ chỉ ở `theme.ts`.
- Theme: nền xám trung tính, màu chủ đạo xanh `#1f55c0`, chữ 14 px, `borderRadius` 6, chiều cao control 32 px (mật độ "middle"). Không dùng `compact` vì control 24 px quá nhỏ cho cảm ứng. Tự chuyển tối/sáng theo `prefers-color-scheme`.
- Font hệ thống (CSP `default-src 'self'` không cho tải font ngoài). Icon: `import { XxxOutlined } from "@ant-design/icons"` theo tên cụ thể, thêm `aria-hidden`.
- Chưa dùng `App` của antd (message/notification/modal tĩnh); thêm khi có nhu cầu đầu tiên và đo lại kích thước chunk.

## Breakpoint và khoảng cách
- `sm` 576 · `md` 768 · `lg` 992 · `xl` 1200 (hằng số ở `ui/useMediaQuery.ts`; dùng `useIsMd`, `useIsLg`, không dùng `Grid.useBreakpoint` vì nháy lần render đầu).
- `< lg`: thanh bên thành `Drawer` mở bằng nút menu ở header; `≥ lg`: sider cố định, thu gọn được. `< md`: bảng chuyển thành danh sách thẻ, chỉ báo trạng thái xuống hàng dưới header.
- Lề nội dung 16 px (`< md`), 24 px (`≥ md`); chiều rộng tối đa 1280 px; khoảng cách giữa khối 16 px (`Row gutter={[16, 16]}`), giữa nút 8 px (`Space wrap`).

## Wrapper
- `PageHeader`: duy nhất nơi tạo `<h1>`; tiêu đề + `tags` + `actions` tự xuống hàng, mô tả ngắn bên dưới, `breadcrumb` tùy chọn.
- `SectionCard`: khối có tiêu đề `<h2>` và vùng `<section aria-labelledby>`.
- `StatusTag`: nhận `label` đã dịch + `tone` (success/error/warning/processing/neutral); không tự suy ra trạng thái. Màu và icon chỉ là phụ trợ; chữ luôn hiển thị; `live` bật `role="status"` cho chỉ báo đổi theo thời gian. Cặp màu chữ/nền đã kiểm ≥ 4,5:1 ở cả hai chế độ (`ui.css`).
- `LoadingBlock` (Skeleton, đọc "Đang tải…", không bao giờ giả vờ đã xong) · `EmptyState` (luôn nói lý do trống) · `ErrorState` (nhận `ApiErrorKind`, thông điệp cố định từ `MESSAGES`, nút "Thử lại" chỉ khi gọi lại được; không bao giờ in nội dung lỗi thô từ server).
- `LiveMessage` (`ui/LiveMessage.tsx`): vùng thông báo kết quả lệnh luôn được gắn sẵn (`role="alert"` cho lỗi, `status` + `aria-live="polite"` cho còn lại), có thể nhận focus (`focusable`); Alert bên trong bỏ role để chỉ đọc một lần. `LoadErrorAlert` (`ui/LoadErrorAlert.tsx`): khối lỗi đọc dữ liệu khi văn bản đã được feature chuẩn hóa theo mã (không phải thông điệp thô); nút "Thử tải lại" chỉ khi gọi lại được.
- `ResponsiveTable`: mẫu chuẩn cho mọi danh sách. `≥ md`: antd `Table` cỡ small (tải lười, ~88 kB gzip, chỉ khi có bảng), cột phụ đánh `responsive: ["lg"]`; `< md`: danh sách thẻ do `renderCard` dựng, cùng dữ kiện, không giấu dữ liệu. Cuộn ngang chỉ là lưới an toàn. Bảng tải lười nên test render phía server kiểm cột (`column.render`) và thẻ (`renderCard`) riêng, không kiểm hàng trong bảng.

## Quy tắc responsive
- Form: một cột ở `< md`; từ `md` dùng `Row/Col` hai cột; nhãn trên ô nhập; nút chính cuối form.
- Hành động: nhóm trong `Space wrap`, không đặt cạnh tiêu đề dài; hành động nguy hiểm tách khỏi hành động chính.
- Không dùng chiều rộng/chiều cao cố định bằng px cho khối nội dung; kiểm tra `document.documentElement.scrollWidth <= innerWidth` ở 360, 768, 1024, 1440 px.

## Trạng thái và a11y
- Mọi trạng thái có nhãn chữ tiếng Việt (UX-017); lỗi dùng `role="alert"`, thay đổi nền dùng `role="status"`/`aria-live="polite"`.
- Landmark: một `<header>`, một `<nav aria-label="Điều hướng chính">`, một `<main id="main-content">` (nhận focus khi đổi route); skip link là phần tử focus đầu tiên.
- Phím tắt có sẵn từ antd: `Esc` đóng Drawer/Modal và trả focus về nút mở; mũi tên di chuyển trong menu. Nút chỉ có icon phải có `aria-label`.

## CSP
- Máy chủ cấp nonce mới cho mỗi lần tải `index.html` và đặt `style-src 'self' 'nonce-…'`; không `unsafe-inline`, không `unsafe-eval`. Thuộc tính `style` của React đi qua CSSOM nên hợp lệ; cấm `<style>` thô, `dangerouslySetInnerHTML`, `setAttribute("style", …)`.
- `ui/styleNonce.ts` gắn nonce cho thẻ `<style>` do chính script của app tạo (rc-table, Drawer không tự truyền nonce); `zodConfig.ts` tắt JIT của zod (thăm dò `new Function`).
- Chunk: mỗi trang là một chunk (`LazyAppRoutes`); `react-vendor` và `icons` tách riêng trong `vite.config.ts`. Mục tiêu chunk vào ban đầu ≤ ~300 kB gzip.
