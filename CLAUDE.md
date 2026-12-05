# Agent OS — hướng dẫn cho agent làm việc trong repo

Ứng dụng web local-first cho một người dùng: UI React/TypeScript trong trình duyệt + backend Node.js/TypeScript trên cùng máy (chỉ loopback) + SQLite. Yêu cầu sản phẩm ở `docs/spec.md` và `docs/modules/`; thiết kế ở `docs/design/`; quyết định kỹ thuật ở `docs/adr/`; kế hoạch ở `docs/superpowers/plans/2026-12-05-agent-os-mvp-implementation.md`.

## Lệnh
- Cài: `npm ci` (`.npmrc` có `ignore-scripts=true`; better-sqlite3 dùng prebuilds)
- Chạy một cú click: `./start.sh` (Linux) / `start.bat` (Windows)
- Dev: `npm run dev` (server + vite; proxy `/api`)
- Kiểm tra: `npm run lint` (0 warning) · `npm run typecheck` · `npm test` · `npm run build`
- E2E: `npm run test:e2e` (Playwright, hiện chưa dùng)
- Mọi thay đổi phải qua đủ 4 lệnh kiểm tra trước khi tạo PR.

## Kiến trúc
- `src/shared/` contracts (Zod): `ApiRequest/ApiResult/EvidenceRef/ErrorEnvelope/DomainEvent`, dùng chung client và server.
- `src/server/`: `bootstrap/` (config, main), `http/` (Fastify, guards, route), `application/` (use case, transaction), `domain/` (module nghiệp vụ MOD-xx), `infrastructure/` (sqlite, runtime-adapters, filesystem).
- `src/client/`: `app/` (layout, route), `routes/`, `features/`, `api/`.
- Backend là trust boundary: validate mọi payload, kiểm tra Host/Origin/CSRF/session, quyền, workspace scope. Trình duyệt không chạm tiến trình, tệp hay SQLite.
- State và event/audit commit cùng transaction, chỉ publish sau commit. Hoàn tất task/run chỉ khi có evidence đã verify.

## Quy ước
- TypeScript strict, ESM, Node ≥ 22.13. Không dùng `any`; không thêm comment lặp lại code.
- Test: Vitest trong `tests/{unit,integration}`; bảo mật và hành vi ranh giới phải có test.
- Nội dung giao diện bằng tiếng Việt; trạng thái luôn có nhãn chữ, không chỉ dùng màu.
- Lỗi trả `ErrorEnvelope` qua `ApiResult`; không lộ stack hay chi tiết nội bộ.
- Không đổi ý nghĩa hay mức ưu tiên P0/P1/P2 của yêu cầu; chỉ làm P0 trong MVP.

## Không được làm
- Không commit trực tiếp lên `main`; mọi thay đổi qua nhánh + PR (chỉ rebase merge, lịch sử thẳng).
- Không thêm dependency mới ngoài ADR khi chưa hỏi owner; quyết định lớn ghi ADR.
- Không tạo shell endpoint, endpoint đọc tệp/DB tùy ý, bật CORS rộng hay bind ngoài loopback.
- Không đưa bí mật, token, email, đường dẫn cá nhân vào repo (repo công khai).
- Không sửa `docs/spec.md` hay `docs/modules/` để khớp implementation.

## Quy trình
- Làm theo plan; chia việc nhỏ; mỗi việc có reviewer độc lập; PM gom thay đổi thành PR đáng kể (không mở quá nhiều PR).
- PR mô tả: tóm tắt, cần owner xem, kiểm tra đã chạy, phần chưa kiểm chứng.
- Sau mỗi giai đoạn cập nhật `.superpowers/sdd/2026-12-05-agent-os-mvp/progress.md`.
