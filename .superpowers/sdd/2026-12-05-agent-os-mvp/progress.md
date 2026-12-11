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

## Phase 1 — Walking skeleton (xong, PR #8 đã merge)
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

## Phase 2 / Slice A — nhánh `phase2/slice-a` (PR chờ owner)
- [x] MOD-03 server: project, workspace guard (canonical path, symlink, approval_required), revalidate khi khởi động — migration 3
- [x] MOD-02 server: agent registry, snapshot bất biến, compatibility mặc định `unknown` — migration 4
- [x] MOD-04 server: task, dependency DAG, acceptance evidence, lịch sử trạng thái append-only — migration 5
- [x] Review an ninh độc lập MOD-03 → 9 sửa (guard allow-list, `WorkspaceGrantChanged`, deny-list home/hệ thống/dataDir, grant không cấp lại khi symlink đổi đích, `recursive_triggers`, archive thu hồi grant, search chịu hàng hỏng)
- [x] UI: trang Projects, Agents, Tasks (BÁM nhau về a11y, stream chung, thông báo tiếng Việt cố định)
- [x] Sửa phiên: launcher in link khi mở trình duyệt thất bại + `--no-browser`; header "Phiên: …" + banner khi chưa có phiên
- Kiểm tra: lint 0 warning, typecheck, 1030 test, build — xanh trên nhánh
- Chưa kiểm chứng: trình duyệt thật (focus, dialog, làm mới theo sự kiện), CI Windows cho test symlink/path, `./start.sh` thật

### Quyết định sản phẩm đang chờ owner (không chặn)
- Xác nhận tiêu chí nghiệm thu thủ công: PM đề nghị để P1; MVP chỉ chấp nhận bằng chứng `verified` do hệ thống ghi (MOD-07/14). Hệ quả D1: task chưa thể `completed` từ UI.
- Task không có tiêu chí bắt buộc: hiện bị từ chối `completed` (theo "hoàn tất chỉ khi có bằng chứng đã xác minh").

### Bàn giao kỹ thuật cho phiên sau
- Số migration đã dùng: 1–11 (12 là số kế tiếp; 11=MOD-06 messages/handoffs/attempts/transport evidence; 10=ghim danh tính file runtime `runtimes.executable_identity` (C3); 6=runtime, 7=session, 8=approval, 9=sửa MOD-09 theo review C2: `grant_id`, thu hồi approval, dựng lại `approval_audit`). Quy ước worktree: `.claude/worktrees/<tên>` (đã exclude cục bộ, ESLint bỏ qua), mỗi agent một worktree + một nhánh, PM cherry-pick vào nhánh slice sau khi verify độc lập.
- Máy tải cao ⇒ test tích hợp có thể timeout 5s ở test đầu mỗi file; chạy lại với `--testTimeout=60000` để phân biệt tải với lỗi thật.
- Khoảng trống contract: `ErrorEnvelope` chưa có `details` có cấu trúc (client tự tính đường chu trình); `ApiClientError` không mang message server; chưa có sửa/xóa tiêu chí và dependency; `EvidenceRef` không có ghi chú văn bản.
- Hợp đồng cho MOD-05/07/14 khi gọi guard: dùng đúng `canonicalPath`, mở với `O_NOFOLLOW` và kiểm lại sau khi mở (TOCTOU); `defaultProjectId` của agent đã được kiểm tra với MOD-03.

## Phase 2 / Slice B — nhánh `phase2/slice-b` (đang làm)
- [x] ADR 0009 (Gemini + Antigravity), ADR 0010 (bước `prepare` bất đồng bộ)
- [x] B2a lớp chạy tiến trình an toàn: spawn không shell, env allow-list, đọc dòng có giới hạn, dừng cây tiến trình có bằng chứng, parser stream-json Claude (`src/server/infrastructure/process/`)
- [x] B1 MOD-01 server: runtime registry, discover/register/probe, bằng chứng capability append-only, rule `ready` cần bằng chứng verified cho start/output/stop — migration 6
- [x] B3 lõi session server MOD-05 (migration 7, supervisor, port runtime, fake): 1412 test xanh trên bản gộp
- [x] B4 trang Runtime UI (kiểu CSS cũ; sẽ restyle bằng antd)
- [x] U0 nền tảng UI Ant Design + layout responsive (ADR 0011): CSP nonce theo response, chunk theo route, `src/client/ui/`, `docs/design/ui-guidelines.md`; mới chuyển trang Overview
- [x] B3b adapter Claude Code thật + lệnh `runtime.verifyCapabilities` (ADR 0013); đã chạy thật 2 phiên haiku, tổng ≈ 0,03 USD; `safe-mode` cô lập hook/MCP/skill của `~/.claude`, đăng nhập vẫn dùng được
- [x] C1 MOD-09 phê duyệt/quyền server (ADR 0012, migration 8): binding sha256, hết hạn, dùng một lần, audit append-only; `RunPolicyPort` chờ MOD-07
- [x] UI antd: UI-R1 (Projects+Agents), UI-R2 (Tasks+Runtime+nút kiểm chứng), UI-S (trang Sessions `/sessions`, demo D2); chỉ còn Overview đã chuyển từ U0, `agents.css` còn rule legacy dùng chung
- [x] Review an ninh độc lập MOD-09 và adapter/process → sửa bằng C2, C3 bên dưới
- [x] P2-C2 sửa review an ninh MOD-09 (nhánh `phase2/c2-approval-fixes`, ADR 0012 đã cập nhật): M1 approval bind `grantId` (A→B→A không sống lại, dòng cũ NULL fail-closed); M2 denial dính (`APPROVAL_DENIED` cho `enforce`/`request`, chỉ `reAsk: true` của người dùng mới hỏi lại); M3 `session.start` qua `enforce` (audit `permission_granted` gắn session/project/agent; `session.continue` là khoảng trống ghi trong ADR); M4 audit `permission_change` cùng transaction với đổi grant + `GET /api/audit` (lọc project/category, cursor `seq`); L1 quét hết approval quá hạn; L4 `approval.cancel` thu hồi approval approved chưa dùng (`approval_revocations`); L6 test kiến trúc `guardUsage` (chỉ guard + `authorization.ts` được gọi guard thô). Nợ ghi ADR: L2, L3, L5, `permissions.check`
- [x] C3 sửa review an ninh process/adapter (nhánh `phase2/c3-adapter-fixes`, ADR 0013 bổ sung): allow-list trên realpath + quy tắc symlink (cây cài chuẩn), đường dẫn chuẩn tắc, ghim danh tính `dev:ino:size:mtimeNs` (migration 10, NULL = phải probe lại), UNC/thiết bị Windows bị chặn, dừng cây có `coverage` + quét con cháu `/proc`, shutdown không để mồ côi, `runFixedCommand` không treo, ReDoS và JSON lồng sâu, test cho mutation sống.
- [x] P2-C4 sửa review lần hai C2/C3 (nhánh `phase2/c4-review2-fixes`, ADR 0012/0013 bổ sung): M1 dừng cây quét con cháu mồ côi bằng marker `AGENT_OS_SESSION_MARKER` + coverage trung thực (verified chỉ khi đủ phạm vi; Windows nhãn `pid`); M2 tập "đang dừng" cho shutdown/killAllSync/abortStart; M3 pin thêm ctime + hạ capability + sự kiện `RuntimeExecutableChanged` khi binary đổi; M4 denial dính qua cancelled/expired và theo khóa rộng không phụ thuộc run/session; L2 guardUsage bằng cây cú pháp TS. Không có migration mới. Nợ ghi ADR: L1 (O(N) approvals), L3 (symlink allow-list theo hình dạng), L4 (hook exit không quét /proc).
- [x] MOD-06 Collaboration Engine server (nhánh `phase2/mod06-collaboration`, ADR 0014 proposed, migration 11): message/handoff bất biến, trạng thái vận chuyển SUY RA từ bằng chứng append-only (thứ hạng đã đổi ở P2-C5 bên dưới, không lùi, khử trùng theo evidence id), retry = lần gửi liên kết, người gửi từ trình duyệt luôn là người dùng, agent chỉ qua `CollaborationService.recordFromAgent`, cổng `RunLookupPort` (mặc định từ chối `runId`) và `MessageTransportPort` (mặc định không có). Chưa có UI. Cần PM xem: nghĩa của `handoff.deliver`, hằng số kích thước.
- [x] P2-C5 sửa review MOD-06 (nhánh `phase2/c5-mod06-review-fixes`, ADR 0014 mục P2-C5, migration 11 sửa tại chỗ): D1 outbox = bằng chứng `stored`, `queued` chỉ khi giao transport thật, không transport/người nhận là user ⇒ `unknown` + `reasonCode`, quét `queued` quá 60 s và khi khởi động ⇒ `timed_out`; D2 thứ hạng `queued<unknown<sent<failed<received` + cờ `evidenceConflict` + sự kiện `MessageEvidenceConflict`, handoff `superseded` giữ nguyên khi nhận muộn; H1 báo cáo transport sai hình, H2 dispatcher không chạy trong call stack publish, M2 evidenceId/outcome do dispatcher kiểm soát, M3 người nhận phải `active` + có vai trò + task/session chưa đóng, M4 supersede theo task và session/run, M6 view có outcome/reasonCode/sourceSequence, M7 chữ rỗng zero-width + lone surrogate, M8 test kiến trúc bằng AST, L3 khóa idempotency theo lần gửi, L6 dispose dọn timer, test `claude-session-hardening` hết flaky. Không làm: L1, L4, L5, L7, L8.
- [x] MOD-07 bước 7a (nhánh `phase2/mod07a-workflow-run`, ADR 0015 proposed, migration 12): định nghĩa workflow có phiên bản (append-only), PLAN đọc thuần `POST /api/workflow-plans`, xác nhận gắn `planHash` do server tính lại trong transaction start, snapshot bất biến, run `queued` + node `pending`, trạng thái suy ra từ lịch sử append-only (trigger SQL ép chuỗi, cặp chuyển, điều kiện `completed`; `completed` không có đường tới trong 7a), trần concurrency cứng 16, `RunPolicyPort`/`RunLookupPort` thật (đóng L5 ADR 0012 cho `runId`; run đã kết thúc ⇒ `COLLABORATION_RUN_CLOSED`), test kiến trúc AST dùng chung `tests/helpers/astKit.ts`. Mutation: 61 phép, 55 bị giết; 6 sống đều tương đương/được che bởi kiểm tra khác (xem ADR). Chưa có scheduler/dispatch/pause/stop/retry/recovery (7b, 7c), chưa có UI. Migration kế tiếp: 13 (7b).
- [x] P2-C6 sửa review độc lập 7a (nhánh `phase2/c6-mod07a-review-fixes`, ADR 0015 mục P2-C6, migration 12 sửa tại chỗ, không có migration 13): planHash v2 phủ cấu hình agent/nội dung task/cấu hình runtime (TOCTOU, vân tay lưu trong snapshot); D1 thiếu grant/runtime/capability nền `start`,`output`,`stop` là blocker (`PLAN_NOT_STARTABLE` 409); D2 một task trong tối đa một run chưa kết thúc (`RUN_TASK_ALREADY_ACTIVE` 409, bảng `active_run_tasks` do trigger giữ = ràng buộc DB + D3) và lệnh mới `workflow.run.cancel` cho run `queued`; M1 `RunPolicyPort` chỉ `confirmed` cho `queued`/`running` và project chưa lưu trữ; M2 trigger `run_nodes` đóng băng, node cần run sống, `event_id` thuộc nhật ký + hình bằng chứng, cột `runs` khớp snapshot, repository tự kiểm bước chuyển (`appendRunTransition`/`appendNodeTransition`); M3 tối đa 50 agent khác nhau; M4 test kiến trúc theo allowlist import từng lớp + danh sách cách vòng; M5 grant thật trong fixture; M6 message có `runId` phải đúng agent của run; vặt: `workflow.update/archive` chặn project lưu trữ, `PROJECT_WORKSPACE_GRANT_MISSING` 409 (đóng phát hiện MOD-03 bên dưới), mã lỗi mới vào `HTTP_STATUS_BY_CODE`. Việc cho 7b ghi trong ADR (liên kết session↔attempt, `failed` so với retry, `session.start` dùng `agent_snapshot_id` của run, `run_controls`). Commit lõi (`d23457f`) chưa khớp test kiến trúc cũ của MOD-07; commit test kiến trúc ngay sau đó mới xanh toàn bộ.
- [x] MOD-07 bước 7b-1 "lõi scheduler" (nhánh `phase2/mod07b1-scheduler`, ADR 0016 proposed, migration 13): run `queued` chạy thật qua MOD-05 (runtime giả trong test). Scheduler trong tiến trình (event + quét 5 s, một bước một transaction, trần concurrency ép bằng trigger `active_run_attempts`), `SessionDispatchPort` (orchestration định nghĩa, sessions cài, nội bộ; `enforce` với `runId` thật, snapshot agent của run; approval ⇒ node `blocked(approval_pending)`, từ chối ⇒ `blocked(dispatch_refused)`), hoàn tất theo bằng chứng qua `AcceptanceEvidencePort` (không có bằng chứng ⇒ `waiting`, không `failed`; MOD-14 chưa ghi bằng chứng nên run thật dừng ở `waiting`), lệnh `workflow.run.pause`/`resume` idempotent (gate dispatch append-only, không pause/stop native, kết quả `pending|confirmed|unknown|rejected`), `GET /api/runs/:id` mở rộng. Kiểm tra: xem `handoff-7b1.md`. Migration kế tiếp: 14.
- [x] P2-C7 sửa review độc lập 7b-1 (nhánh `phase2/mod07b1-scheduler`, ADR 0016 mục "Sửa theo review độc lập", migration 13 sửa tại chỗ): cancel run `queued|running|waiting|paused` khi không còn attempt sống (409 `RUN_HAS_ACTIVE_ATTEMPT`; trigger SQL; run chưa chạy không bị đẩy sang `waiting`; `waiting` dispatch được), khử churn blocked (backoff có tên hằng số + khử trùng cause + `run_node_blocker_history`), `onError` nối logger + cô lập lỗi run, `session.stop` của người dùng ⇒ attempt `cancelled`/node `waiting(session_stopped_by_user)`, approval đóng được xét lại (denial thật vẫn blocked), `waitingOn` dẫn xuất (lệch WO-003 ghi ADR), giết 12 mutation sống. CHƯA làm: `initialPrompt` (snapshot thiếu nội dung task, cần owner), nhường event loop giữa các run (tùy chọn).
- [x] MOD-07 bước 7b-2 "điều khiển run" (nhánh `phase2/mod07b2-controls`, ADR 0017 proposed, migration 14): `workflow.run.stop` (đóng gate, dừng session qua `SessionStopPort`, `confirmed` chỉ khi gate đóng + hết attempt sống ⇒ run `cancelled`; không chứng minh được ⇒ `unknown`), time limit (stop `origin=time_limit` ⇒ run `failed` cause `time_limit`), `workflow.node.retry` (xác nhận trong `retryPolicy`, attempt mới liên kết attempt trước, scheduler dispatch), `workflow.node.instruct` (chỉ khi capability `verified`; thật luôn `unknown` vì MOD-01 chưa có `send`; chỉ lưu hash + độ dài). DỪNG: checkpoint approval (snapshot thiếu trường, đổi planHash cần owner). Bỏ qua: bàn giao MOD-06 (không P0). Sửa theo review độc lập: stop gặp session `creating` thì chờ và `RunStopper` tự thử lại (backoff + event), run đang stop/time limit chưa có verdict không completed, instruct chỉ gửi một lần theo `commandId` và bị chặn khi paused/đang stop, lý do dừng không mất khi runtime báo `stopped` trước. Xem `handoff-7b2.md`. Migration kế tiếp: 15.
- [x] MOD-07 bước 7c "khôi phục" (nhánh `phase2/mod07c-recovery`, ADR 0018 proposed, migration 15): `recoverOnStart` một lần trước scheduler (settle attempt mà MOD-05 đã fail sau restart ⇒ node `waiting`/`blocked` cause `session_lost_on_restart`, reconcile control chưa có kết quả; không dispatch/retry/completed), hold dispatch dẫn xuất (control chưa có kết quả hoặc node mất session chưa retry), `workflow.run.abandon` (xác nhận kép, stop chưa xác nhận quá 120 s và còn attempt sống ⇒ attempt `cancelled` reason `abandoned_unverified`, run `cancelled` cause `abandoned_unverified`, nhả task, không đụng session, không bao giờ completed), `RunDetail.recovery` (`processStopUnverified`). Sau restart runtime bị MOD-01 hạ `unknown` nên dispatch/retry chờ kiểm tra lại runtime. Xem `handoff-7c.md`. Migration kế tiếp: 16.
- [ ] Tiếp: owner quyết trường checkpoint của snapshot, chiếu vòng đời task, `initialPrompt`, `recordFromAgent`, `MessageTransportPort` → 7c recovery → UI Slice D/E
- (Đã sửa ở P2-C6) MOD-03: `project.archive` trên project chưa có workspace grant từng ném lỗi 500; nay `PROJECT_WORKSPACE_GRANT_MISSING` 409.
- Kiểm tra bản gộp (đến C3, UI-R1/R2/S): lint 0 warning, typecheck, build, 1836 test xanh 2 lần (`--testTimeout=60000`)
- Cần review độc lập lần hai cho C2/C3 (chưa làm); `ClaudeSessionRuntime` nay spawn realpath, chưa chạy với `claude` thật sau C3 → owner xác nhận khi demo D2
- Chưa kiểm chứng: Windows (chỉ giả lập; chờ CI), `--safe-mode` với tài khoản đã đăng nhập, định dạng `claude auth status` thật, Gemini/agy
- Khoảng trống ghi nhận: env policy cho `ANTHROPIC_API_KEY`; `runFixedCommand` (B1) chỉ kill tiến trình con, nên thay bằng lớp process B2a khi nối; chưa có API đọc lịch sử `runtime_checks`; tiến trình `detached` còn sống nếu backend crash (MOD-16 xử lý)

## Backlog ghi nhận từ review
- Test điều kiện `process.platform` cho Windows (spawn/kill) ở Slice B
- MOD-03 (review an ninh, hoãn): so sánh Kelvin sign/tên 8.3 trên win32; fs đồng bộ chạy trong transaction `BEGIN IMMEDIATE` (NFS/FUSE treo); `writable` trên Windows là bằng chứng yếu (`accessSync` không xét ACL)
- UI: route `/agents/:id`, phân trang danh sách project >200, map lỗi 400 theo ô, test tương tác (jsdom/Playwright)
- Cô lập user hooks/MCP khi chạy Claude Code headless (Slice B)
- Quyết định chờ owner: Gemini CLI vs Antigravity (FR-003); code owner thứ hai để approve thật
- Dependabot PR #4, #5 (actions bump): đã approve, owner bảo tạm để đó

## Tiếp theo
- Owner review/merge PR Slice A → demo D1 (Projects, Agents, Tasks)
- Slice B (MOD-01/05; ADR 0009 cho Gemini CLI + Antigravity trước khi code adapter Antigravity), rồi C, D, E

## Handoff phiên PM kế tiếp
- Xem `handoff-pm-session-2.md` (7b-1 chờ sửa theo review; WIP ở nhánh local `phase2/mod07b1-scheduler`, commit c211ee3).
