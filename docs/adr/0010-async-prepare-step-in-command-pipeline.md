# 10. Bước `prepare` bất đồng bộ trước transaction trong pipeline lệnh

- Status: proposed (chuyển accepted khi owner merge PR chứa ADR này)
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
- ADR 0003/Phase 1: handler lệnh chạy đồng bộ trong `withTransaction` (SQLite `BEGIN IMMEDIATE`), event qua `tx.appendEvent`, publish sau commit.
- MOD-01 (`runtime.discover|probe|register`) và MOD-05 cần quan sát bất đồng bộ (chạy CLI cục bộ có timeout) trước khi ghi trạng thái. Chạy tiến trình bên trong transaction sẽ giữ khóa ghi SQLite hàng giây.
- Cùng `commandId` phải trả đúng kết quả đã commit, không chạy lại hiệu ứng phụ.

## Decision
We will thêm hook tùy chọn `prepare(payload, {db, commandId, correlationId})` vào `defineCommand`: chạy bất đồng bộ TRƯỚC unit of work, chỉ quan sát (không đổi state), bỏ qua khi `commandId` đã có bản ghi (replay), và kết quả được truyền vào `handler` đồng bộ như tham số thứ tư.

## Options considered
1. **Hook `prepare` (chọn)**: giữ handler đồng bộ và transaction ngắn; chi phí là route lệnh thành async và một tham số thêm cho handler.
2. **Handler async trong transaction**: better-sqlite3 đồng bộ, giữ khóa ghi suốt thời gian chạy CLI; rủi ro treo toàn bộ ghi.
3. **Hai lệnh riêng (observe rồi apply) do browser điều phối**: đẩy phối hợp sang client, trái nguyên tắc backend là trust boundary và kết quả chỉ tin khi commit.
4. **Không làm (ghi kết quả CLI vào state từ nơi khác)**: phá luật state+event cùng transaction.

## Consequences
- Positive: lệnh cũ không đổi; probe/discover idempotent; transaction luôn ngắn.
- Negative / cost: hai lần đọc `findCommand` (route và executor) nên có cửa sổ race: hai request cùng `commandId` song song cùng chạy `prepare`, chỉ một cái commit, cái còn lại replay; `prepare` phải không có hiệu ứng phụ.
- Ngoại lệ có kiểm soát: `runtime.verifyCapabilities` chạy một phiên thật có chi phí trong `prepare` (người dùng xác nhận chi phí bằng `acknowledgeCost: true`); an toàn nhờ single-flight theo `runtimeId` (đang chạy thì từ chối 409), thời hạn tối đa, và `commandId` replay không chạy lại. Hiệu ứng phụ trong `prepare` chỉ được phép khi có cả ba biện pháp này.
- Follow-ups / how to revisit: lệnh start/stop session không dùng `prepare` cho hiệu ứng phụ: `session.start` ghi `creating` rồi supervisor gọi port sau commit; xem lại nếu cần hai lệnh song song cùng `commandId` được xử lý nghiêm ngặt hơn.

## Evidence
- `src/server/application/commands.ts`, `src/server/http/commands.ts`, `tests/integration/runtime.test.ts` (nhánh `phase2/slice-b`).
