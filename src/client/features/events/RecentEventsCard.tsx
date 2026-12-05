import { recentEvents } from "./eventsState.js";
import type { EventStreamSnapshot } from "./eventStreamController.js";
import type { StoredEvent } from "./schemas.js";
import type { StreamStatus } from "./streamStatus.js";

export const RECENT_EVENT_LIMIT = 20;

export const EMPTY_TEXT = 'Chưa có sự kiện nào. Hãy bấm "Gửi ping" ở mục Chẩn đoán.';
export const UNAUTHORIZED_TEXT = "Phiên làm việc hết hạn, hãy mở lại ứng dụng bằng start.sh/start.bat";
export const RESYNC_TEXT =
  "Luồng sự kiện cần đồng bộ lại. Đang tải lại các sự kiện bị lỡ; danh sách bên dưới có thể chưa đầy đủ.";
export const RECONNECTING_TEXT =
  "Luồng sự kiện bị gián đoạn, đang kết nối lại. Danh sách bên dưới có thể chưa phải mới nhất.";
export const CONNECTING_TEXT = "Đang kết nối luồng sự kiện…";

export function formatEventTime(occurredAt: string): string {
  return new Date(occurredAt).toLocaleTimeString("vi-VN", { hour12: false });
}

function Notice({ status }: { status: StreamStatus }) {
  switch (status) {
    case "unauthorized":
      return <p className="result result--error" role="alert">{UNAUTHORIZED_TEXT}</p>;
    case "needs-resync":
      return <p className="result result--error" role="alert">{RESYNC_TEXT}</p>;
    case "reconnecting":
      return <p className="notice" role="status">{RECONNECTING_TEXT}</p>;
    case "connecting":
    case "open":
      return null;
  }
}

function EventRow({ event }: { event: StoredEvent }) {
  return (
    <tr>
      <td>{event.seq}</td>
      <td><code>{event.eventType}</code></td>
      <td><code>{event.eventId.slice(0, 8)}</code></td>
      <td>
        <time dateTime={event.occurredAt}>{formatEventTime(event.occurredAt)}</time>
      </td>
      <td>{event.source}</td>
    </tr>
  );
}

/** Newest events from the shared stream. Purely presentational: the stream runs once in AppLayout. */
export function RecentEventsCard({ stream }: { stream: EventStreamSnapshot }) {
  const events = recentEvents(stream.events, RECENT_EVENT_LIMIT);
  const showEmpty = events.length === 0 && stream.status === "open";
  const showConnecting = events.length === 0 && stream.status === "connecting";
  return (
    <section className="card" aria-labelledby="events-heading">
      <h2 id="events-heading">Sự kiện gần đây</h2>
      <Notice status={stream.status} />
      {showConnecting ? <p className="muted">{CONNECTING_TEXT}</p> : null}
      {showEmpty ? <p className="muted">{EMPTY_TEXT}</p> : null}
      {events.length > 0 ? (
        <div className="table-wrap">
          <table className="event-table">
            <caption className="visually-hidden">
              {String(events.length)} sự kiện mới nhất, mới nhất ở trên cùng
            </caption>
            <thead>
              <tr>
                <th scope="col">Số thứ tự</th>
                <th scope="col">Loại sự kiện</th>
                <th scope="col">Mã</th>
                <th scope="col">Giờ</th>
                <th scope="col">Nguồn</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <EventRow key={event.eventId} event={event} />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
