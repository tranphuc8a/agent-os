# Progress — Agent OS MVP

Plan: docs/superpowers/plans/2026-12-05-agent-os-mvp-implementation.md

## Phase 0 — Nền tảng (xong)
- [x] ADR 0001–0008 + plan + spike runtime CLI — PR #1
- [x] Metadata repo (README, CONTRIBUTING, SECURITY, CODEOWNERS, templates, dependabot) — PR #2
- [x] Scaffold + contracts + guards loopback + CI Ubuntu/Windows + CodeQL — PR #3
- [x] Chính sách repo: rebase-only, bảo vệ main (4 check, 1 code owner approve, linear, admin bypass)
- [x] Launcher start.sh/bat + phục vụ UI cùng origin — PR #6
- [x] Khung UI + điều hướng UI-001 + chỉ báo kết nối (D0) — PR #7
- [x] CLAUDE.md dự án

## Phase 1 — Walking skeleton (nhánh `phase1/foundation`, chờ PR)
- [x] T1 SQLite + migration có checksum + journal append-only + publish-sau-commit
- [x] T3 bảo mật: bootstrap token một lần, cookie phiên, CSRF, redact log (ADR 0004)
- [x] T2 pipeline lệnh idempotent (`POST /api/commands/:operation`, `system.ping`) + thẻ chẩn đoán Overview
- [x] T4a server: SSE `/api/events/stream`, catch-up `/api/events`, migration 2 `payload_hash` (409 `COMMAND_ID_REUSED`), test gate Phase 1
- [x] T4b client: hook luồng sự kiện tự phục hồi, trạng thái luồng ở header, thẻ "Sự kiện gần đây"
- Kiểm tra: lint 0 warning, typecheck, 382 test (3 lần ổn định), build — đều xanh
- Chưa kiểm chứng: `EventSource` thật trong trình duyệt (kết nối lại, 401, CSP), proxy có buffer, e2e Playwright, chạy `./start.sh` thật

### Quyết định kỹ thuật ghi nhận
- Cùng `commandId` + khác payload → 409; hàng cũ (hash rỗng) bỏ qua so sánh payload
- SSE: `Last-Event-ID` thắng `?after`; không có cả hai → chỉ live; `resync` (overflow | cursor_ahead) → client nạp lại từ API rồi nối lại với `after` tường minh
- Stream đóng ở hạn tuyệt đối của phiên; idle-timeout chỉ áp lúc kết nối

## Backlog ghi nhận từ review
- Test điều kiện `process.platform` cho Windows (spawn/kill) ở Slice B
- Cô lập user hooks/MCP khi chạy Claude Code headless (Slice B)
- Quyết định chờ owner: Gemini CLI vs Antigravity (FR-003); code owner thứ hai để approve thật
- Dependabot PR #4, #5 (actions bump): đã approve, owner bảo tạm để đó

## Tiếp theo
- Mở PR Phase 1, owner review/merge → demo D1 (ping → sự kiện live)
- Phase 2 Slice A (MOD-03/04/02), B (MOD-01/05), C, D, E
