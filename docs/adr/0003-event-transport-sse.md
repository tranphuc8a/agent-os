# 3. Event transport: Server-Sent Events

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
Browser cần luồng một chiều server→browser cho `DomainEvent<T>` và output; yêu cầu reconnect, replay, dedupe theo `eventId`, backpressure (FR-060, SC-003, SC-011). Lệnh người dùng đã đi qua HTTP JSON.

## Decision
We will dùng **SSE** (`text/event-stream`) với `id:` = cursor event trong journal, client reconnect bằng `Last-Event-ID`; server replay từ journal SQLite rồi tiếp live. Cursor chỉ là metadata truyền tải, không thay evidence trạng thái owner.

## Options considered
1. **SSE (chọn)**: tự reconnect trong trình duyệt, đi qua HTTP cùng origin, đơn giản. Cost: một chiều; giới hạn 6 kết nối HTTP/1.1 mỗi origin (chỉ dùng một stream chung).
2. **WebSocket**: hai chiều nhưng lệnh đã có HTTP; thêm bề mặt tấn công (Origin check riêng) và tự làm reconnect.
3. **Polling**: đơn giản nhưng khó đạt SC-003 (≤1 s) và tốn tài nguyên.

## Consequences
- Positive: ít code, replay tự nhiên từ journal.
- Negative / cost: cần chiến lược cắt/nén output lớn và cơ chế heartbeat; một stream chung cần lọc theo subscription.
- Revisit khi: cần luồng input hai chiều realtime (ví dụ terminal tương tác/PTY).

## Evidence
- `docs/design/contracts.md` mục "Event-stream semantics".
