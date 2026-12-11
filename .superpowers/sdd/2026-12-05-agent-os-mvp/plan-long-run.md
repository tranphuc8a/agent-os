# Kế hoạch chạy dài tới nghiệm thu MVP (PM, 2026-12-12)

Nguồn chuẩn: `docs/spec.md`, `docs/modules/`, plan `docs/superpowers/plans/2026-12-05-agent-os-mvp-implementation.md`. Chỉ P0. Tài liệu này chỉ sắp thứ tự/phân việc, không đổi yêu cầu.

## Trạng thái đầu kế hoạch
Đã merge vào `main`: Slice A, B, C (MOD-06, MOD-09, MOD-07 tới 7b-2), UI nền antd (Overview, Projects, Agents, Tasks, Runtime, Sessions). Đang làm: 7c (recovery MOD-07 + `workflow.run.abandon`) ở nhánh `phase2/mod07c-recovery`. Migration đã dùng: 1–14.

## Quyết định mặc định (PM tiến hành theo mặc định; owner đổi được, chi phí đổi tăng dần theo thời gian)
| # | Điểm | Mặc định PM | Ghi chú |
|---|---|---|---|
| Q1 | `initialPrompt` của session run + cờ `requiresApproval` theo node | Thêm vào snapshot, `planHash` v3 (một lần đổi) — làm trong đợt W1 | Sửa sớm rẻ hơn sau khi có UI; chưa có dữ liệu thật dùng v2 |
| Q2 | Thời gian `paused` tính vào time limit | Có (như hiện tại) | Đổi được bằng một hằng số + test |
| Q3 | Task không có tiêu chí bắt buộc | Không tự verify (giữ hiện tại) | Hiển thị rõ "cần tiêu chí" trong UI |
| Q4 | Chấp nhận tiêu chí thủ công (MOD-14) | Người dùng xác nhận có ghi evidence `manual`, hiện nhãn riêng, không trộn với `verified` tự động | |
| Q5 | Vị trí menu Runtime, ngân sách session mặc định, cooldown verify | Giữ hiện tại | Chờ phản hồi demo |

## Đợt công việc (mỗi đợt = nhánh + worktree riêng + một PR; tối đa 2 PR mở cùng lúc; mỗi PR có reviewer độc lập)
Migration đặt trước để các nhánh song song không đụng số: 7c=15, W2(MOD-14)=16, W3(MOD-16)=17, W4(MOD-08)=18, W5(MOD-12)=19.

| Đợt | Nội dung | Phụ thuộc | Ghi chú |
|---|---|---|---|
| W0 | Hoàn tất 7c, rebase lên main, PR | — | Đang chạy |
| W1 | `planHash` v3 (Q1): snapshot thêm nội dung task (tiêu đề/mô tả/tiêu chí, có giới hạn độ dài) + `requiresApproval`; `initialPrompt` dẫn xuất từ snapshot; checkpoint approval (`awaiting_approval` → MOD-09) | W0 | Review kỹ: hash, immutability, rò nội dung vào event/log |
| W2 | **MOD-14** artifact/files + ghi bằng chứng chấp nhận (acceptance evidence) → mở đường `completed` thật cho node/run | W0 | Quan trọng nhất: thiếu nó run không hoàn tất end-to-end |
| W3 | **MOD-16** reliability/recovery: khởi động an toàn, tiến trình mồ côi, kill đột ngột (SC-006), kiểm tra toàn vẹn DB | W0 | Có thể song song với W2 |
| W4 | **MOD-08** observability: timeline/event query, log tìm kiếm | W2 (sự kiện), W3 | |
| W5 | **MOD-12** usage: reported/estimated/unavailable, không bịa số | W2 | Có thể song song với W4 |
| D-gate | Review kiến trúc + bảo mật toàn Slice D, báo cáo FR/SC; **owner duyệt (demo D3 phần backend)** | W1–W5 | Theo plan: owner duyệt sau C và D |
| E1 | UI workflow: định nghĩa, plan + xác nhận (`PLAN_CHANGED` xác nhận lại), danh sách run, nhãn chữ cho cause/control/gate | D-gate | antd, responsive, tiếng Việt |
| E2 | UI canvas run (React Flow, ADR 0006): node trạng thái, attempt, pause/resume/stop/retry/abandon, approval | E1 | |
| E3 | UI collaboration (message/handoff, evidence conflict), timeline/usage/artifact | E2, W4, W5 | |
| E4 | Báo cáo cuối run (FR-040), UI-001..008 rà soát, trợ năng cơ bản | E3 | |
| P3 | Tích hợp & nghiệm thu: E2E "REST API quản lý sản phẩm" với ≥2 agent Claude Code thật, SC-003/004/005/006/007/011, review bảo mật (codeguard-security-*, security-review), ma trận FR→test→commit, đóng gói `start.sh/start.bat`, tài liệu chạy thử, Playwright E2E | E4 | Cần owner có `claude` đăng nhập sẵn; chi phí thật nhỏ, xin xác nhận trước |

## Quy trình mỗi đợt (tiết kiệm token)
1. Brief ngắn trỏ vào spec/ADR/handoff (không chép lại); agent làm trong worktree riêng, commit nhỏ, tự chạy lint/typecheck/build/test.
2. PM tự kiểm lại (lint 0 warning, typecheck, build, `npm test -- --testTimeout=60000` ×2).
3. Một reviewer độc lập (code-reviewer) cho phần rủi ro cao (W1, W2, W3, D-gate, E2); phần UI/đơn giản review gộp.
4. Sửa theo review một vòng; push; mở PR nháp (base `main`); chờ CI cả Windows (`while gh pr checks N | grep -qiE 'pending|queued|in_progress'; do sleep 20; done` chạy nền).
5. Owner review/merge (rebase merge); PM rebase các nhánh phụ thuộc (`git rebase --onto origin/main <base cũ>`), cập nhật progress.md và handoff.
Windows pitfalls (memory `feedback-windows-ci-pitfalls`): skipIf(isWindows) cho test POSIX; `rel(file)`; không file khác nhau chỉ hoa/thường. PR không tạo ở nhánh khi base khác `main` (CI chỉ chạy cho PR → main).

## Việc owner cần/được mong
- Merge PR theo thứ tự; xem ADR 0016, 0017, 0018 (proposed) và ADR mới của từng đợt.
- Phản hồi nếu muốn đổi Q1–Q5 (đổi càng sớm càng rẻ).
- Trước P3: đảm bảo `claude` CLI đăng nhập trên máy chạy; xác nhận chi phí chạy thật (ước lượng ghi ở PR P3).
- Demo: D2 (Sessions) xem được ngay; D3 sau D-gate+E2; D4 sau P3.

## Rủi ro theo dõi
MOD-14 chưa có ⇒ run chỉ dừng `waiting` (đúng, không nới). Windows thật chưa kiểm chứng ngoài CI. Adapter Gemini/Antigravity chưa kiểm chứng trên máy thật. Quét O(N) approvals khi lịch sử lớn (L1). Backlog đầy đủ ở handoff-pm-session-2.md.
