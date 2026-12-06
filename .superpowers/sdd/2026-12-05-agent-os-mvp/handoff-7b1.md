# Handoff MOD-07 7b-1 (lõi scheduler)

Nhánh `phase2/mod07b1-scheduler` (từ `phase2/slice-b`), ADR 0016 (proposed), migration 13. Migration kế tiếp: 14.

## Đã làm
- Scheduler trong tiến trình làm cho run `queued` chạy thật qua MOD-05 (runtime giả trong test): đánh thức bằng event + quét 5 s; mỗi bước một transaction; trần concurrency do trigger DB ép.
- `SessionDispatchPort` (orchestration định nghĩa, sessions cài, chỉ nội bộ): `enforce` với `runId` thật, snapshot agent của run, một attempt = một dispatch.
- Hoàn tất theo bằng chứng (`AcceptanceEvidencePort`): không có bằng chứng ⇒ node `waiting`, không `failed`.
- `workflow.run.pause` / `workflow.run.resume` idempotent (gate dispatch append-only; không pause/stop native; outcome `pending|confirmed|unknown|rejected`).
- `GET /api/runs/:id` mở rộng (attempt, control, gate, nguyên nhân từng node); GET danh sách control có con trỏ.

## File chính
- Miền: `src/server/domain/orchestration/{scheduling,stateMachine}.ts` (`planNext` thuần, `nodePath`/`runPath`, `verifyCompletion`, `decideControlOutcome`).
- Ứng dụng: `src/server/application/orchestration/{scheduler,schedulerSteps,schedulerFacts,schedulerPorts,runControlCommands,module}.ts`; `application/sessions/{runDispatch,sessionStartup,runObservation}.ts`; `application/tasks/runFacts.ts`; `application/permissions/approvalState.ts`.
- DB: migration 13 trong `src/server/infrastructure/sqlite/migrations.ts`.
- Test: `tests/integration/orchestration-{scheduler,dispatch,controls,scheduler-security,attempts-persistence}.test.ts`, `tests/integration/helpers/schedulerKit.ts`, `tests/unit/server/orchestrationScheduling.test.ts`, `tests/unit/server/orchestrationArchitecture.test.ts` (mở rộng).

## Quy tắc cần nhớ
- Trạng thái run/node/attempt/gate/control = hàng cuối của lịch sử append-only; gate vắng = mở.
- Run `queued → running` ở dispatch đầu tiên thành công (không có `planning`).
- Dispatch trong một transaction: kiểm plan facts → `startForRun` (enforce + session) → event → attempt → node `queued` → run `running`.
- Approval ⇒ node `blocked(approval_pending)`, chỉ xét lại khi approval `approved`; từ chối khác ⇒ `blocked(dispatch_refused, code)`, không tạo session.
- MOD-14 chưa ghi bằng chứng chấp nhận ⇒ run thật dừng ở `waiting`; task không có tiêu chí `required` không bao giờ verify.
- Pause/resume: control `pending|unknown` chưa giải quyết chặn lệnh kế (409); `reconcileControls` chạy đầu mỗi pass; pause không dừng session đang chạy.
- Chỉ file scheduler sở hữu timer; không file HTTP nào chạm scheduler (test kiến trúc).

## Giới hạn đã biết
- `approvalId` trong nguyên nhân `blocked` có thể cũ sau deny/expire.
- Dispatch bị rollback để rò một "pending start" trong bộ nhớ (như `session.start`).
- Session `stopped` có bằng chứng verified = kết thúc bình thường (chưa có stop run).
- Chưa chiếu vòng đời task; node kẹt dai dẳng có thể ghi lặp lịch sử mỗi lần quét (chưa khử trùng).
- Cancel chỉ cho run `queued` chưa từng chạy.

## Việc tiếp
- 7b-2: stop run, retry (liên kết attempt), time limit, instruction WO-014, approval checkpoint đầy đủ, chiếu vòng đời task, khử trùng nguyên nhân lặp, `recordFromAgent`, `MessageTransportPort`.
- 7c: recovery sau khởi động lại (session mồ côi, attempt `running` mất tiến trình, control `pending`).
- UI: hiển thị nhãn chữ cho `blocked` + nguyên nhân, trạng thái control, gate.

## Kiểm tra (xem kết quả ở ADR 0016 và báo cáo PR)
`npm run lint` (0 warning), `npm run typecheck`, `npm run build`, `npm test -- --testTimeout=60000`; mutation 42 phép (danh sách ở ADR).
