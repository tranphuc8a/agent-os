# Agent OS

Personal AI Agent OS: ứng dụng **local-first** cho một người dùng để quản lý các AI agent chạy trên máy cá nhân, tổ chức công việc thành project/task, điều phối nhiều agent cùng thực hiện một mục tiêu, theo dõi tiến độ theo thời gian thực và kiểm soát các hành động có ảnh hưởng đến workspace.

> **Trạng thái:** đang phát triển MVP (P0). Chưa có bản phát hành. Xem [kế hoạch triển khai](docs/superpowers/plans/2026-12-05-agent-os-mvp-implementation.md).

## Kiến trúc tóm tắt

Giao diện React/TypeScript chạy trong trình duyệt, nói chuyện với một backend Node.js/TypeScript chạy **cùng máy** (chỉ lắng nghe loopback). Backend sở hữu tiến trình runtime CLI (Claude Code, Gemini CLI), truy cập workspace, SQLite, phân quyền và khôi phục. Trình duyệt không truy cập trực tiếp tiến trình, hệ thống tệp hay cơ sở dữ liệu.

## Chạy thử

Yêu cầu: Node.js ≥ 22.13.

```bash
npm ci
npm run dev        # backend + client dev server
./start.sh         # một cú click (Linux); start.bat trên Windows
./start.sh --no-browser   # không tự mở trình duyệt, in link khởi động dùng một lần
```

Kiểm tra chất lượng: `npm run lint` · `npm run typecheck` · `npm test` · `npm run build`.

## Tài liệu

| Tài liệu | Nội dung |
|---|---|
| [docs/spec.md](docs/spec.md) | Đặc tả sản phẩm (FR, UI, SC) |
| [docs/modules/README.md](docs/modules/README.md) | Yêu cầu theo module MOD-01–MOD-16 |
| [docs/design/README.md](docs/design/README.md) | Thiết kế kỹ thuật, kiến trúc, contracts |
| [docs/adr/](docs/adr/) | Quyết định kỹ thuật (ADR) |
| [docs/spikes/](docs/spikes/) | Kết quả thực nghiệm kỹ thuật |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Quy trình đóng góp, git, PR |
| [SECURITY.md](SECURITY.md) | Báo cáo lỗ hổng |

## Giấy phép

[MIT](LICENSE)
