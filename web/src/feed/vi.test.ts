import { describe, expect, test } from "vitest";
import type { ViRow } from "../api/generated/contract/ViRow";
import { MarketSocket, type ViEvent } from "../api/socket";
import { ViBook } from "../stores/viBook";
import type { HubFeed } from "./client";
import { VI_STREAM_SYMBOL } from "./frame";
import type { HubEvent, StreamRef } from "./protocol";
import { hubViRoute, legacyViState } from "./vi";

function fakeFeed() {
  const subs: { ref: StreamRef; handler: (event: HubEvent) => void; live: boolean }[] = [];
  const feed: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      const sub = { ref, handler, live: true };
      subs.push(sub);
      return () => {
        sub.live = false;
      };
    },
  };
  return { feed, subs };
}

const row = (overrides: Partial<ViRow> = {}): ViRow => ({
  code: "005930",
  market: "krx",
  active: true,
  direction: "up",
  triggerPrice: 77_000,
  base: 70_000,
  triggeredAtMs: 1_795_000_005_900,
  releasedAtMs: null,
  ...overrides,
});

describe("허브 VI 경로", () => {
  test("VI 행의 밀리초 시각을 초 단위로 바꾸고 null 시각은 유지한다", () => {
    expect(legacyViState(row())).toEqual({
      symbol: "005930",
      market: "krx",
      active: true,
      direction: "up",
      triggerPrice: 77_000,
      base: 70_000,
      triggeredAt: 1_795_000_005,
      releasedAt: null,
    });
    expect(legacyViState(row({ active: false, direction: null, triggerPrice: null, base: null, triggeredAtMs: null, releasedAtMs: 1_795_000_125_500 }))).toEqual({
      symbol: "005930",
      market: "krx",
      active: false,
      direction: null,
      triggerPrice: null,
      base: null,
      triggeredAt: null,
      releasedAt: 1_795_000_125,
    });
  });

  test("VI:ALL 통합 채널을 구독해 reset 프레임은 vi_snapshot, 증분은 vi_update로 내보낸다", () => {
    const { feed, subs } = fakeFeed();
    const events: ViEvent[] = [];
    const stop = hubViRoute(feed).subscribe((event) => events.push(event));
    const [sub] = subs;
    expect(sub?.ref).toEqual({ channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL });

    const first = row();
    const released = row({ active: false, releasedAtMs: 1_795_000_120_000 });
    const nxt = row({ code: "000660", market: "nxt", direction: "down", triggerPrice: 180_000, base: 200_000 });
    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [first] } } } });
    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "vi", data: { reset: false, rows: [released, nxt] } } } });
    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 3, body: { channel: "vi", data: { reset: true, rows: [] } } } });

    expect(events).toEqual([
      { type: "vi_snapshot", states: [legacyViState(first)] },
      { type: "vi_update", state: legacyViState(released) },
      { type: "vi_update", state: legacyViState(nxt) },
      { type: "vi_snapshot", states: [] },
    ]);
    stop();
    expect(sub?.live).toBe(false);
  });

  test("공개 모드에서 MarketSocket.routeVi로 연결하면 ViBook이 그대로 실시간 갱신된다", () => {
    const { feed, subs } = fakeFeed();
    const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
    const book = new ViBook(socket);
    socket.serveWithoutSocket(1_795_000_000);
    socket.routeVi(hubViRoute(feed));

    expect(book.isKnown()).toBe(false);
    expect(subs).toHaveLength(1);
    const sub = subs[0]!;
    sub.handler({ type: "frame", stream: sub.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [row()] } } } });
    expect(book.isKnown()).toBe(true);
    expect(book.get("005930", "krx")?.active).toBe(true);

    sub.handler({ type: "frame", stream: sub.ref, frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "vi", data: { reset: false, rows: [row({ active: false, releasedAtMs: 1_795_000_120_000 })] } } } });
    expect(book.get("005930", "krx")).toMatchObject({ active: false, releasedAt: 1_795_000_120 });

    socket.routeVi(null);
    expect(sub.live).toBe(false);
  });
});
