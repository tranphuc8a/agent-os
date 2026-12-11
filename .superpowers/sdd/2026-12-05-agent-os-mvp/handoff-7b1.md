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
- Test: `tests/integration/orchestration-{scheduler,dispatch,controls,scheduler-security,attempts-persistence}.test.ts`, `tests/integration/helpers/schedulerKit.ts`, `tests/unit/server/orchestrationScheduling.test.ts`, `tests/unit/server/orchestrationArchitecture.test.ts` (mở rộng), vòng 2: `tests/integration/orchestration-{run-exit,scheduler-churn,scheduler-isolation,scheduler-signals,dispatch-guards,completion-guards,control-guards}.test.ts`, `tests/unit/server/schedulerErrors.test.ts`.

## Quy tắc cần nhớ
- Trạng thái run/node/attempt/gate/control = hàng cuối của lịch sử append-only; gate vắng = mở.
- Run `queued → running` ở dispatch đầu tiên thành công (không có `planning`); run `waiting` về `running` cùng dispatch kế tiếp; run chưa chạy không bị đẩy sang `waiting`.
- Dispatch trong một transaction: kiểm plan facts → `startForRun` (enforce + session) → event → attempt → node `queued` → run `running`.
- Approval ⇒ node `blocked(approval_pending)`, xét lại khi approval không còn `pending` (approved hoặc closed); từ chối ⇒ `blocked(dispatch_refused, code)`, denial thật không xét lại; cause mới ghi vào `run_node_blocker_history`.
- MOD-14 chưa ghi bằng chứng chấp nhận ⇒ run thật dừng ở `waiting`; task không có tiêu chí `required` không bao giờ verify.
- Pause/resume: control `pending|unknown` chưa giải quyết chặn lệnh kế (409); `reconcileControls` chạy đầu mỗi pass; pause không dừng session đang chạy.
- Chỉ file scheduler sở hữu timer; không file HTTP nào chạm scheduler (test kiến trúc).

## Giới hạn đã biết
- `approvalId` trong nguyên nhân `blocked` có thể cũ cho tới lần xét lại kế tiếp (backoff hoặc event).
- Dispatch bị rollback để rò một "pending start" trong bộ nhớ (như `session.start`).
- Session `stopped` có bằng chứng verified và không có lý do dừng = kết thúc bình thường; dừng theo yêu cầu (`user_stop`...) = attempt `cancelled`, node `waiting(session_stopped_by_user)`.
- Chưa chiếu vòng đời task.
- Cancel run: được khi không còn attempt sống (409 `RUN_HAS_ACTIVE_ATTEMPT` khi còn); không động session (stop run = 7b-2).
- `initialPrompt` cho session của run CHƯA làm: snapshot không có nội dung task (chỉ `taskContentHash`), cần quyết định owner (thêm trường vào snapshot = đổi planHash, hoặc chỉ dùng mục tiêu + tên bước).
- Backoff từ chối/lỗi nằm trong bộ nhớ (restart hỏi lại một lần); hằng số ở `contracts/orchestration.ts`.

## Việc tiếp
- 7b-2: stop run, retry (liên kết attempt), time limit, instruction WO-014, approval checkpoint đầy đủ, chiếu vòng đời task, `initialPrompt`, `recordFromAgent`, `MessageTransportPort`.
- 7c: recovery sau khởi động lại (session mồ côi, attempt `running` mất tiến trình, control `pending`).
- UI: hiển thị nhãn chữ cho `blocked` + nguyên nhân, trạng thái control, gate.

## Kiểm tra (xem kết quả ở ADR 0016 và báo cáo PR)
`npm run lint` (0 warning), `npm run typecheck`, `npm run build`, `npm test -- --testTimeout=60000`; mutation: 42 phép vòng 1 + vòng 2 (16 phép của review + 15 phép mã mới), đều bị giết/tương đương (ADR 0016).
