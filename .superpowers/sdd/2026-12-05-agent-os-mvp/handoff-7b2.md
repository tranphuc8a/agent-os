# Handoff MOD-07 7b-2 (điều khiển run: stop, retry, time limit, instruct)

Nhánh `phase2/mod07b2-controls` (từ `phase2/mod07b1-scheduler`), ADR 0017 (proposed), migration 14. Migration kế tiếp: 15.

## Đã làm
- `workflow.run.stop`: ghi control `pending`; scheduler đóng gate, `RunStopper` dừng từng session qua `SessionStopPort`; `confirmed` chỉ khi gate `closed` + không còn attempt sống ⇒ run `cancelled` (cause `stopped_by_user`). Session còn `creating` ⇒ chờ (control `pending`). Không chứng minh được ⇒ `unknown`, run giữ nguyên; `RunStopper` tự hỏi lại theo backoff (5 s nhân đôi, trần 60 s), khi có event session đổi, hoặc khi người dùng stop lại.
- Time limit: scheduler tự tạo control `stop` `origin=time_limit` (cùng đường dừng); run `failed` cause `time_limit`, không bao giờ `completed`; tính từ `confirmedAt`, gồm cả thời gian paused.
- `workflow.node.retry`: chỉ ghi quyết định xác nhận (`node_retry_authorizations`); scheduler dispatch attempt mới liên kết attempt trước; trong `maxRetriesPerNode` (0 = không retry); không tự retry.
- `workflow.node.instruct`: gửi qua `SessionInstructionPort` chỉ khi capability `verified` + session `waiting`; chỉ lưu sha256 + độ dài. Capability thật luôn `unknown` (MOD-01 chưa có `send`) ⇒ trên thật luôn 409 `CAPABILITY_UNVERIFIED`.

## File chính
- Miền: `src/server/domain/orchestration/controls.ts` (thuần: `checkRunStop`, `checkRetry`, `checkInstruction`, `decideStopSettlement`, `timeLimitDue`, `stopEnd`); `scheduling.ts` (`retryAuthorized`).
- Ứng dụng: `application/orchestration/{runStop,runStopCommands,runStopper,nodeRetryCommands,nodeInstructCommands}.ts`, `scheduler.ts` (`enforceTimeLimits`, pass có hai lần `settleControls`), `schedulerPorts.ts` (`SessionStopPort`, `SessionInstructionPort`); `application/sessions/{runStop,runInstruction}.ts`; `sessionSupervisor.stopAndRecord`.
- DB: migration 14 (`origin`, trigger stop/failed, `node_retry_authorizations`, `node_instructions`); repository: `listLiveAttempts`, `insertRetryAuthorization`, `listRetryAuthorizedAttemptIds`, `insertInstruction`.
- Test: `tests/integration/orchestration-{stop,time-limit,retry,instruct,controls-persistence}.test.ts`, `tests/unit/server/orchestrationControls.test.ts`, kit `schedulerKit.ts` (`stopOf`, `retryOf`).

## Quy tắc cần nhớ
- Không có trạng thái `stopped`/`timed_out`: stop ⇒ `cancelled`, hết giờ ⇒ `failed` (cause phân biệt).
- Một control chưa giải quyết chặn control khác; stop lặp lại khi `pending|unknown` = redrive.
- Stop/time limit chưa có verdict ⇒ KHÔNG hoàn tất node hay run (`RunFacts.ending`); instruct bị chặn khi paused/gate đóng/đang stop; cùng `commandId` instruct chỉ gửi một lần.
- Nội dung chỉ dẫn không bao giờ được lưu hay log; chỉ hash + độ dài.
- Module orchestration lộ `commandOptions` (`observeGate`, `instruction`); app/harness dùng nó cho registry.

## Chưa làm / giới hạn
- Checkpoint approval DỪNG: snapshot không có trường `requiresApproval`; thêm = đổi planHash, cần owner (ADR 0017).
- Bàn giao MOD-06 tối thiểu: bỏ qua (không P0).
- Chiếu vòng đời task, `initialPrompt`, `recordFromAgent`, `MessageTransportPort`: còn lại.
- 7c: recovery sau khởi động lại (stop `pending`/`unknown` mồ côi, session mất tiến trình, control chưa giải quyết).
- Nguyên nhân từ chối dispatch của node `waiting` đang retry chưa hiển thị (chỉ kẹt).
- 7c: lối thoát cho stop không bao giờ xác nhận (xác nhận bỏ qua/đánh dấu mồ côi, nhả `active_run_tasks`, có audit); rủi ro task kẹt khi runtime không chứng minh được dừng.
- Đợi MOD-01 `send`: evidence `sent` hiện do module sessions tự khai; cần bằng chứng runtime.
- Cần xác nhận: tên lệnh `workflow.node.retry` lệch design `workflow.run.retryNode`; time limit tính cả thời gian paused.

## Kiểm tra
`npm run lint` (0 warning), `npm run typecheck`, `npm run build`, `npm test -- --testTimeout=60000`; kết quả mutation ở ADR 0017.
