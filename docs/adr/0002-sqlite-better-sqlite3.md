# 2. SQLite: better-sqlite3 và migration tự quản

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
SQLite chỉ backend được mở. State và event/audit phải commit trong cùng một transaction trước khi publish (`contracts.md`). Cần chạy trên Ubuntu và Windows (CI Windows trên GitHub Actions). Node đang dùng là v22.22.1.

## Decision
We will dùng **better-sqlite3** (API đồng bộ, transaction rõ ràng) cùng một migration runner đơn giản dựa trên bảng `schema_migrations` và các file SQL đánh số, chạy trước khi nhận run dispatch. WAL bật mặc định.

## Options considered
1. **better-sqlite3 (chọn)**: transaction đồng bộ dễ đảm bảo "commit trước, publish sau", prebuilt binary cho Linux/Windows. Cost: native addon; query nặng chặn event loop.
2. **`node:sqlite` built-in**: không native addon nhưng vẫn experimental ở Node 22, API còn đổi.
3. **ORM (Drizzle/Prisma)**: thêm lớp trừu tượng, thêm dependency lớn; chưa cần.

## Consequences
- Positive: ít dependency, hành vi transaction dễ suy luận và test.
- Negative / cost: native addon cần kiểm chứng trên Windows CI; query dài phải đẩy sang worker thread khi đo thấy chặn.
- Revisit khi: `node:sqlite` ổn định (stable) hoặc SC-004 (p95 300 ms) bị vi phạm do chặn event loop.

## Evidence
- Kiểm chứng Linux/Windows qua CI `.github/workflows/ci.yml`.
- 2026-12-05, CI Windows lần đầu: `npm ci` thất bại vì `binding.gyp` khiến npm chạy `node-gyp rebuild` (không tìm được Visual Studio trên runner). Gói đã kèm `prebuilds/win32-x64.node`, nên repo đặt `ignore-scripts=true` trong `.npmrc` để dùng binary dựng sẵn (đã kiểm chứng trên Linux: truy vấn SQLite chạy không cần build).
- Triển khai Phase 1 (T1): migration định nghĩa trong TypeScript (`src/server/infrastructure/sqlite/migrations.ts`, checksum sha256 trên chuỗi SQL) thay vì file `.sql` đánh số, để không phải sao chép file vào bản build; runner từ chối khi checksum đổi, phiên bản có khoảng trống, hoặc DB mới hơn bản build. Journal `events` chỉ-ghi-thêm bằng trigger chặn UPDATE/DELETE; `withTransaction` đồng bộ, publish sau commit.
