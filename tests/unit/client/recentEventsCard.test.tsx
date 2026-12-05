import { renderToString } from "react-dom/server";
import { prerender } from "react-dom/static";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import { EventStreamBadge } from "../../../src/client/features/events/EventStreamStatus.js";
import {
  CONNECTING_TEXT,
  EMPTY_TEXT,
  formatEventTime,
  RECENT_EVENT_LIMIT,
  RECONNECTING_TEXT,
  RecentEventsCard,
  RESYNC_TEXT,
  UNAUTHORIZED_TEXT,
} from "../../../src/client/features/events/RecentEventsCard.js";
import { eventsReducer, INITIAL_EVENTS_STATE } from "../../../src/client/features/events/eventsState.js";
import type { EventStreamSnapshot } from "../../../src/client/features/events/eventStreamController.js";
import type { StreamStatus } from "../../../src/client/features/events/streamStatus.js";
import { makeEvent } from "./eventsTestKit.js";

function snapshot(status: StreamStatus, count = 0): EventStreamSnapshot {
  let events = INITIAL_EVENTS_STATE;
  for (let seq = 1; seq <= count; seq += 1) events = eventsReducer(events, { type: "received", event: makeEvent(seq) });
  return { status, events };
}

/** prerender waits for the lazily loaded Table chunk, which renderToString cannot. */
async function card(stream: EventStreamSnapshot): Promise<string> {
  const { prelude } = await prerender(<RecentEventsCard stream={stream} />);
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}

function rows(html: string): number {
  return html.split('class="ant-table-row').length - 1;
}

function cell(html: string, text: string): boolean {
  return new RegExp(`<td[^>]*>${text}</td>`).test(html);
}

describe("RecentEventsCard", () => {
  it("shows the Vietnamese empty state when the stream is open and nothing arrived", async () => {
    const html = await card(snapshot("open"));
    expect(html).toContain("Sự kiện gần đây");
    expect(html).toContain(EMPTY_TEXT.replaceAll('"', "&quot;"));
    expect(html).not.toContain("<table");
  });

  it("shows a connecting hint instead of the empty claim while connecting", async () => {
    const html = await card(snapshot("connecting"));
    expect(html).toContain(CONNECTING_TEXT);
    expect(html).not.toContain("Chưa có sự kiện nào");
  });

  it("lists the newest 20 events with seq, type, 8-char id, local time and source", async () => {
    const html = await card(snapshot("open", 30));
    expect(rows(html)).toBe(RECENT_EVENT_LIMIT);
    const newest = makeEvent(30);
    expect(cell(html, "30")).toBe(true);
    expect(cell(html, "11")).toBe(true);
    expect(cell(html, "10")).toBe(false);
    expect(html).toContain("<code>system.pinged</code>");
    expect(html).toContain(`<code>${newest.eventId.slice(0, 8)}</code>`);
    expect(html).not.toContain(`>${newest.eventId}<`);
    expect(html).toContain(formatEventTime(newest.occurredAt));
    expect(cell(html, "system")).toBe(true);
    expect(html.search(/<td[^>]*>30<\/td>/)).toBeLessThan(html.search(/<td[^>]*>29<\/td>/));
    expect(html).not.toContain(EMPTY_TEXT);
  });

  it("formats time with toLocaleTimeString in the local zone", () => {
    const iso = "2026-12-05T08:09:10.000Z";
    expect(formatEventTime(iso)).toBe(new Date(iso).toLocaleTimeString("vi-VN", { hour12: false }));
  });

  it("shows an explicit alert for needs-resync and keeps already known events", async () => {
    const html = await card(snapshot("needs-resync", 2));
    expect(html).toContain(RESYNC_TEXT);
    expect(html).toContain('role="alert"');
    expect(cell(html, "2")).toBe(true);
  });

  it("shows the exact unauthorized message as an alert", async () => {
    const html = await card(snapshot("unauthorized"));
    expect(UNAUTHORIZED_TEXT).toBe("Phiên làm việc hết hạn, hãy mở lại ứng dụng bằng start.sh/start.bat");
    expect(html).toContain(UNAUTHORIZED_TEXT);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Chưa có sự kiện nào");
  });

  it("warns that the list may be stale while reconnecting", async () => {
    const html = await card(snapshot("reconnecting", 1));
    expect(html).toContain(RECONNECTING_TEXT);
  });

  it("never renders a <style> element", async () => {
    for (const status of ["connecting", "open", "reconnecting", "needs-resync", "unauthorized"] as const) {
      expect(await card(snapshot(status, 3))).not.toContain("<style");
    }
  });
});

describe("EventStreamBadge", () => {
  it.each([
    ["connecting", "Luồng sự kiện: Đang kết nối"],
    ["open", "Luồng sự kiện: Đã kết nối"],
    ["reconnecting", "Luồng sự kiện: Đang kết nối lại"],
    ["needs-resync", "Luồng sự kiện: Cần đồng bộ lại"],
    ["unauthorized", "Luồng sự kiện: Phiên hết hạn"],
  ] as const)("renders %s as a text label", (status, text) => {
    const html = renderToString(<EventStreamBadge status={status} />).replaceAll("<!-- -->", "");
    expect(html).toContain(text);
    expect(html).toContain('role="status"');
  });
});

describe("shell integration", () => {
  it("renders the stream line once in the header and one events card on the overview", () => {
    const html = renderToString(
      <StaticRouter location="/">
        <AppRoutes />
      </StaticRouter>,
    ).replaceAll("<!-- -->", "");
    expect(html.split("Luồng sự kiện: Đang kết nối").length - 1).toBe(1);
    expect(html.split("Sự kiện gần đây").length - 1).toBe(1);
    expect(html).toContain(CONNECTING_TEXT);
  });
});
