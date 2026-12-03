import { describe, expect, test } from "vitest";
import type { AccountStatus } from "../api/generated/AccountStatus";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import type { ViRow } from "../api/generated/contract/ViRow";
import { MarketSocket, type ViEvent } from "../api/socket";
import { bindPublicViRoute } from "../stores/realtime";
import { ViBook } from "../stores/viBook";
import { HubFeed, type PageLife, type WorkerLink } from "./client";
import { encodeFeedFrame, VI_STREAM_SYMBOL } from "./frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "./hub";
import { CONNECTION_LIMIT_CLOSE_CODE, CONNECTION_LIMIT_RETRY_MS, type HubEvent, RECONNECT_DELAYS_MS, type StreamRef, type WorkerMessage } from "./protocol";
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
    expect(book.isKnown()).toBe(false);
    expect(book.get("005930", "krx")).toBeNull();
  });

  test("공개 모드에서 허브 link(live:false)나 rejected가 오면 ViBook의 active VI와 known을 초기화한다", () => {
    const { feed, subs } = fakeFeed();
    const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
    const book = new ViBook(socket);
    socket.serveWithoutSocket(1_795_000_000);
    socket.routeVi(hubViRoute(feed));

    const sub = subs[0]!;
    sub.handler({ type: "frame", stream: sub.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [row()] } } } });
    expect(book.isKnown()).toBe(true);
    expect(book.get("005930", "krx")?.active).toBe(true);

    sub.handler({ type: "link", stream: sub.ref, live: false, atMs: 1_795_000_050_000, reason: "connection_limit" });
    expect(book.isKnown()).toBe(false);
    expect(book.get("005930", "krx")).toBeNull();

    sub.handler({ type: "frame", stream: sub.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 2, body: { channel: "vi", data: { reset: true, rows: [row()] } } } });
    expect(book.isKnown()).toBe(true);
    sub.handler({ type: "rejected", stream: sub.ref, reason: "subscription_limit" });
    expect(book.isKnown()).toBe(false);
    expect(book.get("005930", "krx")).toBeNull();
  });

  test("bindPublicViRoute는 로그아웃·미확인 상태에서는 VI:ALL을 구독하지 않고 로그인 시에만 연결한다", () => {
    const { feed, subs } = fakeFeed();
    const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
    const book = new ViBook(socket);
    socket.serveWithoutSocket(1_795_000_000);

    let status: AccountStatus | null = null;
    const listeners = new Set<(state: { readonly status: AccountStatus | null }) => void>();
    const setStatus = (next: AccountStatus | null) => {
      status = next;
      for (const listener of listeners) listener({ status });
    };
    const stop = bindPublicViRoute(socket, feed, {
      getState: () => ({ status }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });

    expect(subs).toHaveLength(0);
    setStatus({ state: "signed_out" });
    expect(subs).toHaveLength(0);

    setStatus({
      state: "signed_in",
      provider: "google",
      accountId: "acc-1",
      signedInAt: 1,
      sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    });
    expect(subs).toHaveLength(1);
    expect(subs[0]!.live).toBe(true);
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [row()] } } } });
    expect(book.get("005930", "krx")?.active).toBe(true);

    setStatus({ state: "signed_out" });
    expect(subs[0]!.live).toBe(false);
    expect(book.isKnown()).toBe(false);
    expect(book.get("005930", "krx")).toBeNull();
    stop();
  });

  test("공개 모드에서 일시 WS 끊김·티켓 실패·4029 복구 뒤 동일 epoch subscribed만 와도 ViBook이 캐시 스냅샷으로 복원된다", async () => {
    const VI: StreamRef = { channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL };
    let now = 1_000_000;
    const timers: { at: number; run: () => void; live: boolean }[] = [];
    const advance = (ms: number) => {
      now += ms;
      for (const timer of timers.filter((t) => t.live && t.at <= now)) {
        timer.live = false;
        timer.run();
      }
    };
    const sockets: HubSocketEvents[] = [];
    const hub = new FeedHub({
      connect: (_url, on) => {
        sockets.push(on);
        return { send: () => {}, close: () => {} };
      },
      now: () => now,
      later: (run, ms) => {
        const timer = { at: now + ms, run, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
    });
    let toTab: (message: WorkerMessage) => void = () => {};
    const port: TabPort = { post: (message) => toTab(message) };
    const worker: WorkerLink = {
      post: (message) => hub.receive(port, message),
      listen: (handler) => {
        toTab = handler;
      },
    };
    const page: PageLife = { visible: () => true, onChange: () => {}, onLeave: () => {}, every: () => {} };
    let ticketCalls = 0;
    const feed = new HubFeed(
      worker,
      async () => {
        ticketCalls++;
        if (ticketCalls === 2) throw new Error("ticket expired");
        return { url: "wss://rt.example/v1/feed", ticket: `t-${ticketCalls}` };
      },
      page,
    );
    const flush = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };
    const reply = (message: FeedServerMessage) => sockets.at(-1)!.text(JSON.stringify(message));
    const push = (frame: FeedFrame) => {
      const bytes = encodeFeedFrame(frame);
      sockets.at(-1)!.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    };

    const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
    const book = new ViBook(socket);
    socket.serveWithoutSocket(1_795_000_000);
    socket.routeVi(hubViRoute(feed));
    await flush();

    sockets.at(-1)!.open();
    reply({ type: "subscribed", ...VI, symbolId: 9, epoch: 11 });
    push({ kind: "snapshot", venue: "combined", symbol: 9, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [row()] } } });
    expect(book.isKnown()).toBe(true);
    expect(book.get("005930", "krx")?.active).toBe(true);

    sockets.at(-1)!.close(1006, "");
    expect(book.isKnown()).toBe(false);
    expect(book.get("005930", "krx")).toBeNull();

    advance(RECONNECT_DELAYS_MS[0]);
    await flush();
    advance(RECONNECT_DELAYS_MS[1]);
    await flush();
    sockets.at(-1)!.open();
    reply({ type: "subscribed", ...VI, symbolId: 12, epoch: 11 });
    expect(book.isKnown()).toBe(true);
    expect(book.get("005930", "krx")?.active).toBe(true);

    sockets.at(-1)!.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    expect(book.isKnown()).toBe(false);
    expect(book.get("005930", "krx")).toBeNull();

    advance(CONNECTION_LIMIT_RETRY_MS);
    await flush();
    sockets.at(-1)!.open();
    reply({ type: "subscribed", ...VI, symbolId: 15, epoch: 11 });
    expect(book.isKnown()).toBe(true);
    expect(book.get("005930", "krx")?.active).toBe(true);
  });
});
