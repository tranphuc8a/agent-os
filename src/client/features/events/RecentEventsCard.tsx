import { Alert, type TableProps } from "antd";
import { EmptyState } from "../../ui/EmptyState.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { SectionCard } from "../../ui/SectionCard.js";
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
      return <Alert className="ui-notice" type="error" showIcon role="alert" title={UNAUTHORIZED_TEXT} />;
    case "needs-resync":
      return <Alert className="ui-notice" type="warning" showIcon role="alert" title={RESYNC_TEXT} />;
    case "reconnecting":
      return <Alert className="ui-notice" type="info" showIcon role="status" title={RECONNECTING_TEXT} />;
    case "connecting":
    case "open":
      return null;
  }
}

const COLUMNS: NonNullable<TableProps<StoredEvent>["columns"]> = [
  { title: "Số thứ tự", dataIndex: "seq", key: "seq" },
  { title: "Loại sự kiện", key: "type", render: (_, event) => <code>{event.eventType}</code> },
  { title: "Mã", key: "id", render: (_, event) => <code>{event.eventId.slice(0, 8)}</code> },
  {
    title: "Giờ",
    key: "time",
    render: (_, event) => <time dateTime={event.occurredAt}>{formatEventTime(event.occurredAt)}</time>,
  },
  { title: "Nguồn", dataIndex: "source", key: "source" },
];

function EventCard({ event }: { event: StoredEvent }) {
  return (
    <div className="ui-event-card">
      <code>{event.eventType}</code>
      <div className="ui-event-card__meta">
        <span>#{event.seq}</span>
        <code>{event.eventId.slice(0, 8)}</code>
        <time dateTime={event.occurredAt}>{formatEventTime(event.occurredAt)}</time>
        <span>{event.source}</span>
      </div>
    </div>
  );
}

/** Newest events from the shared stream. Purely presentational: the stream runs once in AppLayout. */
export function RecentEventsCard({ stream }: { stream: EventStreamSnapshot }) {
  const events = recentEvents(stream.events, RECENT_EVENT_LIMIT);
  const showEmpty = events.length === 0 && stream.status === "open";
  const showConnecting = events.length === 0 && stream.status === "connecting";
  return (
    <SectionCard title="Sự kiện gần đây">
      <Notice status={stream.status} />
      {showConnecting ? <p className="ui-muted">{CONNECTING_TEXT}</p> : null}
      {showEmpty ? <EmptyState description={EMPTY_TEXT} /> : null}
      {events.length > 0 ? (
        <ResponsiveTable
          label={`${String(events.length)} sự kiện mới nhất, mới nhất ở trên cùng`}
          rows={events}
          rowKey={(event) => event.eventId}
          columns={COLUMNS}
          renderCard={(event) => <EventCard event={event} />}
        />
      ) : null}
    </SectionCard>
  );
}
