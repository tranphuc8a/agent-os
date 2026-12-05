# 12. Ràng buộc, vòng đời và quyền dùng một lần của approval (MOD-09)

- Status: proposed (chuyển accepted khi owner merge PR chứa ADR này)
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
- Thiết kế MOD-09 (§4–§7) yêu cầu approval gắn đúng agent/action/target canonical/scope/run, không dùng lại, hết hạn có tên, audit append-only, và "unknown permission là deny-or-await". Nhiều chi tiết (thời hạn, dùng một lần, denied rồi hỏi lại, phân loại) để lại cho plan.
- `ApprovalGate` của MOD-03 là cổng đồng bộ, chỉ đọc; guard không biết đường dẫn canonical ngoài workspace nên không thể bind từ phía caller.

## Decision
We will: (1) **Bind** bằng sha256 trên bộ có thứ tự cố định `(project, agent, action, target canonical, scope canonical, run, session)`; target và scope luôn do backend suy ra từ guard MOD-03 (gate "ghi lại" điều guard hỏi), không nhận từ trình duyệt. (2) **Phân loại P0**: read/write/create trong workspace đã verify → `granted` (có audit); `destructive`, `outside_workspace` hoặc target ngoài scope → cần approval; scope/target chưa xác lập hoặc action ngoài allow-list → deny/unknown, không bao giờ allow. (3) **Vòng đời suy ra, không lưu**: bảng `approvals` bất biến; không có dòng quyết định = pending; `approval_decisions` (PRIMARY KEY = tối đa một quyết định) cho approved/denied/expired/cancelled; trigger DB chặn approve khi đã quá hạn, quyết định thứ hai, và chỉ cho `user` approve/deny. (4) **Hạn có tên**: pending hết hạn sau `APPROVAL_PENDING_TTL_MS` (30 phút) → `expired` (ghi nhận lười ở lệnh/đọc/khởi động; hết hạn không bao giờ thành approved hay denied); approved chỉ dùng được trong `APPROVAL_USABLE_WINDOW_MS` (10 phút). (5) **Dùng một lần**: `ApprovalGate.evaluate` chỉ "peek" (không ghi); executor gọi `enforce` (chỉ nội bộ, không có HTTP) để tiêu thụ approval trong cùng transaction với audit/event. (6) **Quyết định** là lệnh có phiên + CSRF kèm `bindingHash` đã hiển thị; lỗi lưu state hoặc audit → `APPROVAL_NOT_PERSISTED`/`AUDIT_PERSISTENCE_FAILED`, giữ pending, không event. (7) **Hỏi lại sau denied/expired/cancelled** được phép nhưng bản mới ghi `supersedesApprovalId` (người dùng thấy lịch sử) và tối đa 200 request pending. (8) Approve khi grant đã bị thu hồi/đổi gốc → `SCOPE_REVOKED`, request bị hủy. (9) Run policy: chỉ port `RunPolicyPort`; mặc định "chưa xác nhận" nên action gắn run bị chặn `RUN_POLICY_NOT_CONFIRMED`.

## Options considered
1. **Lifecycle suy ra + bảng bất biến (chọn)**: không thể lệch trạng thái/quyết định; cost: JOIN khi đọc.
2. Cột `lifecycle` có thể UPDATE: đơn giản hơn nhưng cần trigger ngăn đổi ngược và dễ lệch với audit.
3. Approve "mãi mãi cho binding": tiện nhưng thành quyền thường trực, trái "không dùng lại".
4. Nhận target/scope từ client: bị thay thế đường dẫn (symlink, `..`).

## Consequences
- Positive: mọi đường tắt (đọc lại, replay, đua) đều bị chặn ở DB lẫn ứng dụng; test được từng ràng buộc.
- Negative / cost: một người dùng bận có thể để approval hết hạn (hỏi lại); `target`/`scope` tuyệt đối hiện trong response vì người dùng cần xem để duyệt (không bao giờ có dataDir: guard chặn trước).
- Chưa làm / để lại: UI; `RunPolicy` chi tiết (MOD-07); hành động của session cần approval (design MOD-05 chưa phân loại tin nhắn tự do); kết quả thực thi `ApprovalActionOutcome` (executor, MOD-07+); P1 FR-047/048.

## Evidence
- `docs/design/modules/09-permissions-approval.md`, `src/server/application/permissions/`, `tests/integration/approvals-*.test.ts`.
