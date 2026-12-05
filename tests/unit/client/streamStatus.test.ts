import { describe, expect, it } from "vitest";
import {
  describeStreamStatus,
  INITIAL_STREAM_STATUS,
  nextStreamStatus,
  type StreamStatus,
} from "../../../src/client/features/events/streamStatus.js";

describe("nextStreamStatus", () => {
  it("starts connecting and opens on open or on a message", () => {
    expect(INITIAL_STREAM_STATUS).toBe("connecting");
    expect(nextStreamStatus("connecting", "open")).toBe("open");
    expect(nextStreamStatus("reconnecting", "message")).toBe("open");
  });

  it("goes reconnecting on error and back to open", () => {
    expect(nextStreamStatus("open", "error")).toBe("reconnecting");
    expect(nextStreamStatus("connecting", "error")).toBe("reconnecting");
    expect(nextStreamStatus("reconnecting", "open")).toBe("open");
  });

  it("needs-resync on resync and is not hidden by errors or stale messages", () => {
    expect(nextStreamStatus("open", "resync")).toBe("needs-resync");
    expect(nextStreamStatus("needs-resync", "error")).toBe("needs-resync");
    expect(nextStreamStatus("needs-resync", "message")).toBe("needs-resync");
    expect(nextStreamStatus("needs-resync", "reopening")).toBe("connecting");
  });

  it("session expiry is terminal", () => {
    expect(nextStreamStatus("open", "session-expired")).toBe("unauthorized");
    for (const signal of ["open", "message", "error", "resync", "reopening"] as const) {
      expect(nextStreamStatus("unauthorized", signal)).toBe("unauthorized");
    }
  });

  it("gives every status a distinct text label (never colour-only)", () => {
    const statuses: StreamStatus[] = ["connecting", "open", "reconnecting", "needs-resync", "unauthorized"];
    const labels = statuses.map((status) => describeStreamStatus(status).label);
    expect(labels).toEqual([
      "Đang kết nối",
      "Đã kết nối",
      "Đang kết nối lại",
      "Cần đồng bộ lại",
      "Phiên hết hạn",
    ]);
    expect(new Set(statuses.map((status) => describeStreamStatus(status).icon)).size).toBe(5);
  });
});
