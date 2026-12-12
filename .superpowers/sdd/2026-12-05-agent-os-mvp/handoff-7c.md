# Handoff MOD-07 7c (khôi phục sau khởi động lại, bỏ qua stop không xác nhận)

Nhánh `phase2/mod07c-recovery` (PR #17), ADR 0018 (proposed), migration 15 (chưa phát hành, đã sửa tại chỗ khi review). Migration kế tiếp: 16.

## Đã làm
- **Khóa instance** (`bootstrap/instanceGuard.ts`, `infrastructure/sqlite/instanceLock.ts`): `main.ts` giữ `BEGIN EXCLUSIVE` trên `instance.lock` của dataDir và kiểm cổng trống TRƯỚC `createContainer`; backend thứ hai thoát mã 1, không đọc/ghi DB. Khóa tự nhả khi tiến trình chết.
- **`recoverOnStart`** (`application/orchestration/recovery.ts`, gọi trong `createOrchestrationModule` trước khi scheduler gắn vào bus): settle attempt mà MOD-05 đã fail sau restart (node `waiting`/`blocked`, cause `session_lost_on_restart`), reconcile control `pending|unknown`; không dispatch/retry/completed; idempotent. Mọi vòng cô lập lỗi theo run (`runsFailed`); lỗi không gắn run ⇒ `complete=false`: backend vẫn lên, scheduler KHÔNG gắn (không dispatch) tới lần khởi động sau.
- **Hold dispatch** dẫn xuất từ dữ liệu bền (`domain/orchestration/recovery.ts`): `control_unsettled`, `lost_on_restart`, `recovery`.
- **Run không `completed`** khi còn attempt mới nhất mất do restart (kể cả node không bắt buộc).
- **Stop sau restart không `confirmed`** chỉ vì restart: có attempt mất do restart ⇒ control giữ `unknown`, run không cancelled, task không nhả (`decideStopSettlement(..., lostAttempts)`).
- **`workflow.run.abandon`** (`runAbandon.ts`, `abandonFacts.ts`): xác nhận kép; (a) stop mới nhất chưa có kết quả quá 120 s và có attempt sống hoặc mất do restart; (b) attempt mất do restart, không attempt sống, không stop đang chờ (không phải chờ). Attempt sống ⇒ `cancelled` reason `abandoned_unverified`; attempt mất giữ `failed`; control ⇒ `rejected`; run ⇒ `cancelled` cause `abandoned_unverified`; phát đủ event. `workflow.run.cancel` với attempt mất do restart ⇒ 409 `RUN_HAS_UNVERIFIED_PROCESS`.
- **Sau abandon**: `RunStopper` vẫn thử dừng best-effort session của attempt đã abandon (tối đa `ORCHESTRATION_ABANDONED_STOP_MAX_TRIES`), không ghi gì lên run. Plan có risk `task_process_unverified` (không blocker); `RunDetail.recovery.earlierProcessUnverified`.
- Migration 15: `run_abandonments` (control_id nullable, `lost_attempts`, trigger kiểm số attempt sống/mất, `julianday` NULL) + 2 trigger dấu hiệu abandon.

## File chính
- Miền: `domain/orchestration/{recovery,controls,scheduling,plan}.ts`.
- Ứng dụng: `application/orchestration/{recovery,runAbandon,abandonFacts,runStop,runStopper,runCommands,module,orchestrationViews,planService}.ts`.
- Test: `tests/unit/server/orchestrationRecovery.test.ts`; `tests/integration/orchestration-{recovery,recovery-isolation,abandon,abandon-persistence}.test.ts`; `tests/integration/instance-lock.test.ts` (+ `tests/fixtures/hold-instance-lock.mjs`); kit `schedulerKit.ts` (`restartScheduler`, `markRuntimeReady`, `abandonOf`).

## Quy tắc cần nhớ
- Restart giả lập = đóng harness rồi `startHarness` lại trên cùng file DB (`persistent: true`); runtime cũ không bao giờ xác nhận stop nên session còn `running` tới khi MOD-05 sweep.
- Sau restart runtime bị MOD-01 hạ `unknown`: dispatch/retry bị `dispatch_refused` tới khi kiểm tra lại runtime (`markRuntimeReady` trong test).
- Không có trạng thái attempt `abandoned` (reason + trigger). Run abandon là `cancelled` + cause + cờ: điểm lệch có ý thức so `docs/modules/07` mục 6, cần owner xác nhận.
- Orchestration chỉ đọc `sessionRepository` (find*) và `isUnsettledLifecycle`; đừng mở rộng thêm.
- `assertion not.toContain(path)` trên JSON vô hiệu trên Windows: dùng `mentionsPath` (`tests/helpers/fsKit.ts`).

## Chưa làm / giới hạn
- Backoff, tập stop đã thử và bộ đếm thử dừng sau abandon ở bộ nhớ (mất khi restart). Không tìm/giết tiến trình mồ côi (không dùng pid); MOD-16 chưa có `RecoveryDecision`.
- Lệnh "xác nhận đã xem" mở hold mà không retry/abandon (cho `maxRetriesPerNode=0`): đề xuất, cần owner, chưa làm.
- Ngưỡng 120 s theo đồng hồ tường; `RunRecoveryObserved` ở transaction riêng (ADR 0018).
- UI cho `recovery`/`abandon` (Slice D/E) chưa có. Còn lại từ 7b: checkpoint approval (đổi planHash), chiếu vòng đời task, `initialPrompt`, `recordFromAgent`, `MessageTransportPort`, `send` của MOD-01 cho instruct.

## Kiểm tra
`npm run lint` (0 warning), `npm run typecheck`, `npm run build`, `npm test -- --testTimeout=60000`; đột biến ở ADR 0018.
