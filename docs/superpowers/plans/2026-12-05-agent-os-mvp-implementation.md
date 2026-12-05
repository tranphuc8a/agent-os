# Agent OS — Kế hoạch triển khai MVP (P0)

**Ngày:** 2026-12-05 · **Trạng thái:** Đã duyệt hướng chung bởi project owner · **Người điều phối:** PM (Claude)
**Nguồn:** [spec](../../spec.md) · [module requirements](../../modules/README.md) · [thiết kế](../../design/README.md) · [webapp architecture](../specs/2026-12-03-agent-os-webapp-architecture-design.md) · [ADR](../../adr/)

## Phạm vi và nguyên tắc
- Chỉ **P0**. P1/P2 không vào tiêu chí nghiệm thu MVP (xem Phase 4).
- Bất biến giữ nguyên từ thiết kế: hoàn tất chỉ khi có evidence verify; commit rồi mới publish; `pauseRun` ≠ pause native; chỉ auto-resume step an toàn; approval gắn action/target/scope/run; không default ngầm cho concurrency/retry; runtime capability unknown/unsupported = không khả dụng.
- Bộ công nghệ: ADR 0001–0008 (Fastify+Zod, better-sqlite3, SSE, token+CSRF, spawn không shell, React+Vite+React Flow, Vitest+Playwright, CI Ubuntu+Windows, Gemini = unknown tới khi probe).
- Quy trình mỗi task: implementer (agent mới) → test từ mục "Test cases" của module design → reviewer độc lập → `lint`+`typecheck`+`test` xanh → bằng chứng → PM ghi nhận.
- Git: nhánh riêng, commit nhỏ, không commit vào `main`; push/PR theo yêu cầu owner. Dependency mới ngoài ADR phải qua ADR/hỏi owner.
- Thiết kế sai khác với thực tế → cập nhật design doc cùng commit + ADR nếu là quyết định.

## Phase 0 — Nền tảng
| Việc | Đầu ra | Trạng thái |
|---|---|---|
| ADR 0001–0008 | `docs/adr/` | xong (0005 proposed chờ spike) |
| Spike runtime CLI | `docs/spikes/2026-12-05-runtime-cli-spike.md` | đang chạy |
| Scaffold + contracts + health + kiểm tra Host/Origin | `src/`, `package.json` | đang chạy |
| CI GitHub Actions Ubuntu+Windows | `.github/workflows/ci.yml` | đang chạy |
| `CLAUDE.md` dự án (lệnh thật) | `CLAUDE.md` | sau scaffold |
**Cổng 0:** lint/typecheck/test/build xanh cục bộ; CI Windows xanh sau khi owner cho phép push; owner duyệt báo cáo Phase 0.

## Phase 1 — Walking skeleton (nền chung)
1. SQLite + migration runner + transaction ghi state kèm event journal (commit trước, publish sau).
2. Idempotency theo `commandId` (replay trả cùng outcome).
3. Token bootstrap + cookie + CSRF (ADR 0004); test origin lạ, DNS rebinding Host.
4. SSE journal replay `Last-Event-ID`, dedupe `eventId`, heartbeat (ADR 0003).
5. Khung UI: layout, điều hướng UI-001, trạng thái mất kết nối (FR-060).
**Cổng 1:** test bảo mật + test replay/dedupe xanh; một lệnh mẫu chạy trọn đường browser→API→SQLite→SSE→UI.

## Phase 2 — Vertical slices (mỗi slice gồm cả UI của nó)
| Slice | Module → FR chính | Ghi chú |
|---|---|---|
| **A** (3 task song song) | MOD-03 (FR-015,016,041) · MOD-04 (FR-017–019,025) · MOD-02 (FR-009–012) | Workspace guard canonical path/symlink; DAG không cycle; snapshot agent bất biến |
| **B** | MOD-01 (FR-001–003) · MOD-05 (FR-004–007,038–039) | Adapter Claude Code verified; Gemini `unknown` tới khi probe (ADR 0008) |
| **C** (tuần tự, review kỹ) | MOD-06 (FR-026–029) · MOD-09 (FR-041–046) · MOD-07 (FR-023–025,030,031,037,038,045) | Rủi ro cao nhất: scheduler, approval, run policy do người dùng xác nhận |
| **D** | MOD-08 (FR-034–036,039) · MOD-12 (FR-049–050) · MOD-14 (FR-020) · MOD-16 (FR-056–060) | Timeline, usage reported/estimated/unavailable, recovery an toàn |
| **E** | MOD-15 (UI-001–008, FR-034–040) | Canvas run bằng React Flow (ADR 0006), báo cáo cuối; chốt thư viện UI chung khi bắt đầu |
**Cổng 2 (mỗi slice):** test theo module design xanh; reviewer độc lập duyệt; báo cáo FR/SC đạt; owner duyệt sau slice C và D.

## Phase 3 — Tích hợp và nghiệm thu MVP
- E2E kịch bản "REST API quản lý sản phẩm" (spec §13), ≥2 agent qua runtime thật (Claude Code).
- Đo SC-003/004/005; kiểm thử SC-006 (kill đột ngột), SC-007 (5 agent/10 task), SC-011 (ngắt/nối SSE).
- Review bảo mật (`codeguard-security-*`, `security-review`) và review kiến trúc toàn nhánh.
- Ma trận FR → test → commit; đóng gói lệnh chạy Linux/Windows; tài liệu chạy thử.

## Mốc demo sớm (owner nghiệm thu song song)
Khởi chạy bằng một cú click: `start.sh` (Linux) hoặc `start.bat` (Windows). Cả hai tự cài dependency, build khi mã nguồn đổi, chạy service, mở trình duyệt; log hiển thị trong chính cửa sổ terminal đó.

| Demo | Nội dung xem được | Gắn với |
|---|---|---|
| **D0** | Mở app, khung điều hướng UI-001, trạng thái backend/kết nối | cuối Phase 0–1 |
| **D1** | Trang Runtime: phát hiện Claude Code, phiên bản, capability (unknown/verified); Project + Task (bảng trạng thái, phụ thuộc) | Slice A + B (phần discovery) |
| **D2** | Tạo Agent, mở Session với Claude Code, xem output realtime, stop | Slice B |
| **D3** | Run nhiều agent có task/dependency trên canvas, approval, pause/resume/stop | Slice C + D + E |
| **D4** | Kịch bản end-to-end spec §13, báo cáo cuối, khôi phục sau restart | Phase 3 |
Mỗi demo: PM báo owner kèm hướng dẫn xem và phần chưa làm; phản hồi của owner được ghi vào tracker và điều chỉnh backlog trước slice kế tiếp.

## Phase 4 — Sau MVP (chờ owner quyết)
Skills/tools (MOD-10), MCP (MOD-11), usage báo cáo/ngân sách, memory (MOD-13), artifact versioning, visual workflow editor (nền React Flow).

## Rủi ro đang theo dõi
| Rủi ro | Xử lý |
|---|---|
| Gemini không probe được (không gói trả phí) | ADR 0008; nghiệm thu bằng Claude Code, ghi rõ giới hạn |
| Hành vi Windows không test cục bộ | CI matrix Windows; test điều kiện `process.platform` |
| Hành vi CLI đổi theo phiên bản | Probe capability + ghi phiên bản; spike lặp khi nâng cấp |
| Phạm vi lớn | Slice nhỏ, chỉ P0, cổng duyệt |
