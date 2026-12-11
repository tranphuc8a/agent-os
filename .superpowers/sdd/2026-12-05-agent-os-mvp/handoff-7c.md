# Handoff MOD-07 7c (khôi phục sau khởi động lại, bỏ qua stop không xác nhận)

Nhánh `phase2/mod07c-recovery` (từ `phase2/mod07b2-controls`), ADR 0018 (proposed), migration 15. Migration kế tiếp: 16.

## Đã làm
- `recoverOnStart` (`application/orchestration/recovery.ts`, gọi trong `createOrchestrationModule` trước khi scheduler gắn vào bus): settle attempt mà MOD-05 đã fail sau restart (attempt `failed`, node `waiting`/`blocked` với cause `session_lost_on_restart`), rồi reconcile control `pending|unknown`; không dispatch, không retry, không completed; idempotent; kết quả là `RecoverySummary` (đếm) và event `RunRecoveryObserved`. `main.ts` ghi log.
- Hold dispatch dẫn xuất từ dữ liệu bền (`domain/orchestration/recovery.ts`): `control_unsettled` (không dispatch gì), `lost_on_restart` (chỉ retry đã xác nhận được qua), `recovery` (chỉ trong lúc khôi phục). Không có bảng/trạng thái riêng.
- `workflow.run.abandon` (`application/orchestration/runAbandon.ts`): xác nhận kép; chỉ khi control mới nhất là stop `pending|unknown` quá 120 s (`ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS`) và còn attempt sống; ghi `run_abandonments`, attempt `cancelled` reason `abandoned_unverified` (bằng chứng `unknown`), control `rejected`, run `cancelled` cause `abandoned_unverified`, nhả task; không đụng session.
- View `RunDetail.recovery` (`reasons`, `lostOnRestart`, `dispatchHeld`, `abandoned`, `processStopUnverified`, `abandonableAt`).
- Migration 15 (`run_abandonments` + 3 trigger). Lỗi `RUN_NOT_ABANDONABLE` ⇒ 409.

## File chính
- Miền: `domain/orchestration/{recovery,controls,scheduling}.ts` (`dispatchHoldOf`, `holdAllows`, `recoveryOf`, `checkAbandon`, `abandonAvailability`, `abandonableAtMs`).
- Ứng dụng: `application/orchestration/{recovery,runAbandon,module,schedulerFacts,schedulerSteps,orchestrationViews}.ts`.
- DB: migration 15; repository `insertAbandonment`, `findAbandonment`, `hasStopControl`.
- Test: `tests/unit/server/orchestrationRecovery.test.ts`; `tests/integration/orchestration-{recovery,abandon,abandon-persistence}.test.ts`; kit `schedulerKit.ts` (`restartScheduler`, `markRuntimeReady`, `abandonOf`, `setupScheduler({persistent})`).

## Quy tắc cần nhớ
- Restart giả lập = đóng harness rồi `startHarness` lại trên cùng file DB (`persistent: true`); supervisor mới rỗng, MOD-05 đã fail session cũ.
- Sau restart runtime bị MOD-01 hạ `unknown`: dispatch/retry bị `dispatch_refused` tới khi kiểm tra lại runtime (`markRuntimeReady` trong test).
- Không có trạng thái attempt `abandoned` (đã cân nhắc, xem ADR); dấu hiệu là reason + trigger.
- Hold `lost_on_restart` giữ cả node độc lập chưa chạy tới khi retry/hủy run.

## Chưa làm / giới hạn
- Backoff từ chối dispatch và tập stop "đã thử" trong bộ nhớ: mất khi restart (hỏi lại một lần).
- Không tìm/giết tiến trình mồ côi (không dùng pid); MOD-16 chưa có `RecoveryDecision`.
- Lệnh "xác nhận đã xem" mở hold mà không retry (cần cho `maxRetriesPerNode=0`): đề xuất, chưa làm.
- UI cho `recovery`/`abandon` (Slice D/E) chưa có.
- Còn lại từ 7b: checkpoint approval (đổi planHash), chiếu vòng đời task, `initialPrompt`, `recordFromAgent`, `MessageTransportPort`, `send` của MOD-01 cho instruct.

## Kiểm tra
`npm run lint` (0 warning), `npm run typecheck`, `npm run build`, `npm test -- --testTimeout=60000`; mutation ở ADR 0018.
