# Progress — Agent OS MVP

Plan: docs/superpowers/plans/2026-12-05-agent-os-mvp-implementation.md

## Phase 0 — Nền tảng
- [x] ADR 0001–0008 + plan + spike runtime CLI — PR #1 merged
- [x] Metadata repo (README, CONTRIBUTING, SECURITY, CODEOWNERS, templates, dependabot) — PR #2 merged
- [x] Scaffold + contracts + guards loopback + CI Ubuntu/Windows + CodeQL — PR #3 merged (51 test)
- [x] Chính sách repo: rebase-only, bảo vệ main (4 check, 1 code owner approve, linear, admin bypass)
- [ ] Launcher start.sh/bat + phục vụ UI cùng origin (nhánh phase0/launch, agent đang làm)
- [ ] Khung UI + điều hướng UI-001 + chỉ báo kết nối (D0)
- [ ] CLAUDE.md dự án

## Backlog ghi nhận từ review
- Phase 1: session token + CSRF (ADR 0004); redact token trong log; test điều kiện process.platform cho Windows (spawn/kill)
- Quyết định chờ owner: Gemini CLI vs Antigravity (FR-003); code owner thứ hai để approve thật
- Dependabot PR #4, #5 (actions bump) chờ owner
