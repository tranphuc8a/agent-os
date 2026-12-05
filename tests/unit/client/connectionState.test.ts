import { describe, expect, it } from "vitest";
import {
  classifyHealthReply,
  describeConnection,
  INITIAL_CONNECTION_STATE,
  lastSuccessAt,
  nextConnectionState,
  type ConnectionState,
} from "../../../src/client/features/connection/connectionState.js";

const okBody = { ok: true, data: { status: "ok" }, evidence: [] };

describe("nextConnectionState", () => {
  it("starts in checking", () => {
    expect(INITIAL_CONNECTION_STATE).toEqual({ kind: "checking" });
  });

  it("connects on success and records the time", () => {
    expect(nextConnectionState(INITIAL_CONNECTION_STATE, { ok: true, at: 100 })).toEqual({
      kind: "connected",
      lastSuccessAt: 100,
    });
  });

  it("goes from checking to disconnected with no last success", () => {
    expect(
      nextConnectionState(INITIAL_CONNECTION_STATE, { ok: false, reason: "network" }),
    ).toEqual({ kind: "disconnected", lastSuccessAt: null, reason: "network" });
  });

  it("keeps the last success time when a later check fails", () => {
    const connected: ConnectionState = { kind: "connected", lastSuccessAt: 100 };
    const lost = nextConnectionState(connected, { ok: false, reason: "timeout" });
    expect(lost).toEqual({ kind: "disconnected", lastSuccessAt: 100, reason: "timeout" });
    const again = nextConnectionState(lost, { ok: false, reason: "network" });
    expect(lastSuccessAt(again)).toBe(100);
  });

  it("reconnects and updates the time after a disconnect", () => {
    const lost: ConnectionState = { kind: "disconnected", lastSuccessAt: 100, reason: "network" };
    expect(nextConnectionState(lost, { ok: true, at: 200 })).toEqual({
      kind: "connected",
      lastSuccessAt: 200,
    });
  });
});

describe("classifyHealthReply", () => {
  it("accepts a valid ok envelope on HTTP 2xx", () => {
    expect(classifyHealthReply(true, okBody, 5)).toEqual({ ok: true, at: 5 });
  });

  it("rejects malformed bodies with a short reason code, not parser output", () => {
    for (const body of [null, "ok", {}, { ok: true }, { ok: true, data: { status: "bad" }, evidence: [] }]) {
      expect(classifyHealthReply(true, body, 5)).toEqual({ ok: false, reason: "invalid_response" });
    }
  });

  it("treats a non-2xx reply as http_error even with a valid body", () => {
    expect(classifyHealthReply(false, okBody, 5)).toEqual({ ok: false, reason: "http_error" });
    expect(classifyHealthReply(false, "<html>", 5)).toEqual({ ok: false, reason: "http_error" });
  });

  it("maps a well-formed error envelope to backend_error", () => {
    const body = {
      ok: false,
      error: {
        code: "X",
        message: "boom",
        source: "test",
        retryable: true,
        correlationId: "7d444840-9dc0-41b7-8c2a-3a5b1f6c2f10",
      },
    };
    expect(classifyHealthReply(false, body, 5)).toEqual({ ok: false, reason: "backend_error" });
  });
});

describe("describeConnection", () => {
  it("gives each state a text label and a distinct icon", () => {
    const views = [
      describeConnection({ kind: "checking" }),
      describeConnection({ kind: "connected", lastSuccessAt: 1 }),
      describeConnection({ kind: "disconnected", lastSuccessAt: null, reason: "network" }),
    ];
    expect(views.map((view) => view.label)).toEqual(["Đang kiểm tra", "Đã kết nối", "Mất kết nối"]);
    expect(new Set(views.map((view) => view.icon)).size).toBe(3);
  });
});
