# Đóng góp

## Quy trình
1. Tạo nhánh từ `main` (`feature/...`, `fix/...`, `docs/...`, `chore/...`). Không commit trực tiếp vào `main`.
2. Commit nhỏ, thông điệp theo [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `ci:`).
3. Mở Pull Request vào `main`, điền đủ mẫu PR.
4. PR chỉ được merge khi **mọi kiểm tra CI đều pass** (lint, typecheck, test, build trên Ubuntu và Windows; CodeQL; dependency review).
5. Merge bằng **rebase** để giữ lịch sử thẳng. Squash và merge commit bị tắt.

## Quy tắc mã nguồn
- Yêu cầu sản phẩm nằm ở `docs/spec.md` và `docs/modules/`; không đổi ý nghĩa hay mức ưu tiên (P0/P1/P2) khi implement.
- Thiết kế kỹ thuật ở `docs/design/`; nếu thực tế khác thiết kế, cập nhật tài liệu trong cùng PR (thêm ADR nếu là quyết định đáng kể).
- Thêm dependency mới cần nêu lý do trong PR; quyết định lớn ghi thành ADR trong `docs/adr/`.
- Mỗi thay đổi hành vi đi kèm test. Chạy `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` trước khi mở PR.
- Không commit bí mật, token, email cá nhân hay đường dẫn cá nhân (repo công khai).
