import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { FeedEvent, FeedRequest, SubEvent } from "./marketSocket";
import type { SeriesKey } from "../api/bars";
import type { HubFeed } from "./client";
import type { BarRoute, FeedRoute } from "./hubRoutes";
import { UNSEQUENCED_HUB_BAR } from "./unsettledBars";
import type { HubEvent, StreamRef, SubscribeOptions } from "./protocol";
import { directBarRoute, directFeedRoute, directQuoteSource, HANDOVER_MAX_MS, UPGRADE_HYSTERESIS_MS, type DirectEngine, type PresenceView } from "./router";
import type { VenueBookWant } from "../vault/protocol";
import { SeatWants, WANT_PRIORITY } from "./seats";
import { EngineFeed } from "./direct/engineFeed";
import { wantedSymbols } from "../vault/symbolDemand";

const BOOK: StreamRef = { channel: "book", venue: "combined", symbol: "005930" };
const BARS: StreamRef = { channel: "bars", venue: "combined", symbol: "005930" };
const state = { atMs: 1, asks: [{ price: 70_100, quantity: 5 }], bids: [{ price: 70_000, quantity: 4 }], totalAskQuantity: 5, totalBidQuantity: 4, expected: null };
const bookFrame = (at: number): HubEvent => ({ type: "frame", stream: BOOK, frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "book", data: { ...state, atMs: at } } } });
const AFTER_HOURS: StreamRef = { channel: "after_hours", venue: "combined", symbol: "005930" };
const afterHoursFrame = (atMs: number, totalAsk: number, totalBid: number): HubEvent => ({
  type: "frame",
  stream: AFTER_HOURS,
  frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "after_hours", data: { atMs, totalAsk, totalBid } } },
});
const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });

class Clock {
  now = 100_000;
  timers: { at: number; run: () => void; live: boolean }[] = [];
  readonly deps = {
    now: () => this.now,
    setTimer: (run: () => void, ms: number) => {
      const timer = { at: this.now + ms, run, live: true };
      this.timers.push(timer);
      return timer;
    },
    clearTimer: (handle: unknown) => ((handle as { live: boolean }).live = false),
  };
  advance(ms: number): void {
    this.now += ms;
    for (const timer of [...this.timers]) if (timer.live && timer.at <= this.now) {
      timer.live = false;
      timer.run();
    }
  }
}

class Presence implements PresenceView {
  seated = new Set<string>();
  listeners = new Set<() => void>();
  direct = (symbol: string) => this.seated.has(symbol);
  subscribe = (listener: () => void) => (this.listeners.add(listener), () => this.listeners.delete(listener));
  set(symbols: string[]): void {
    this.seated = new Set(symbols);
    for (const listener of [...this.listeners]) listener();
  }
}

interface Sub<E> {
  readonly handler: (event: E) => void;
  stopped: boolean;
}

function rig() {
  const clock = new Clock();
  const presence = new Presence();
  const engineSubs: { ref: StreamRef; handler: (event: HubEvent) => void; stopped: boolean }[] = [];
  const feed: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref, handler) => {
      const sub = { ref, handler, stopped: false };
      engineSubs.push(sub);
      return () => (sub.stopped = true);
    },
  };
  const sentWants: (readonly string[])[] = [];
  const sentVenueBooks: (readonly VenueBookWant[])[] = [];
  const wants = new SeatWants((demand) => {
    sentWants.push(wantedSymbols(demand));
    sentVenueBooks.push(demand.venueBooks);
  }, clock.deps);
  const engine: DirectEngine = { feed, presence, wants };
  const fallbackFeeds: (Sub<FeedEvent> & { request: FeedRequest })[] = [];
  const fallbackFeed: FeedRoute = {
    handles: () => true,
    subscribe: (request, _sub, handler) => {
      const sub = { request, handler, stopped: false };
      fallbackFeeds.push(sub);
      return () => (sub.stopped = true);
    },
  };
  const fallbackBars: (Sub<SubEvent> & { key: SeriesKey })[] = [];
  const fallbackBar: BarRoute = {
    handles: () => true,
    subscribe: (key, _sub, handler) => {
      const sub = { key, handler, stopped: false };
      fallbackBars.push(sub);
      return () => (sub.stopped = true);
    },
  };
  const delivered: FeedEvent[] = [];
  const route = directFeedRoute(engine, fallbackFeed, clock.deps);
  const open = (request: FeedRequest = { symbol: "005930", kind: "book" }) => route.subscribe(request, "s1", (event) => delivered.push(event));
  return { clock, presence, engineSubs, fallbackFeeds, fallbackBars, fallbackBar, engine, delivered, route, open, sentWants, sentVenueBooks };
}

const types = (events: FeedEvent[]) => events.map((event) => event.type);

describe("직결 라우터(시세)", () => {
  test("자리가 있으면 직결로 구독하고 허브(대체)는 부르지 않는다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open();
    expect(r.engineSubs.map((sub) => sub.ref)).toEqual([BOOK, { channel: "after_hours", venue: "combined", symbol: "005930" }]);
    expect(r.fallbackFeeds).toEqual([]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    r.engineSubs[0]!.handler(bookFrame(1));
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_book"]);
  });

  test("KRX·NXT 호가도 자리 하나로 직결에서 받고, 시간외 잔량은 NXT만 구독하지 않는다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open({ symbol: "005930", kind: "book", venue: "krx" });
    r.open({ symbol: "005930", kind: "book", venue: "nxt" });
    expect(r.engineSubs.map((sub) => sub.ref)).toEqual([{ ...BOOK, venue: "krx" }, AFTER_HOURS, { ...BOOK, venue: "nxt" }]);
    expect(r.fallbackFeeds).toEqual([]);
    r.clock.advance(100);
    expect(r.sentWants).toEqual([["005930"]]);
    r.engineSubs[1]!.handler(afterHoursFrame(5_000, 1_500, 0));
    expect(r.delivered).toEqual([{ type: "feed_after_hours", sub: "s1", totals: { t: 5, askQty: 1_500, bidQty: 0 } }]);
  });

  test("거래소별 호가도 자리가 없으면 대체(허브)로 가고 종목을 원한다", () => {
    const r = rig();
    r.open({ symbol: "005930", kind: "book", venue: "krx" });
    expect(r.engineSubs).toEqual([]);
    expect(r.fallbackFeeds.map((sub) => sub.request)).toEqual([{ symbol: "005930", kind: "book", venue: "krx" }]);
    r.clock.advance(100);
    expect(r.sentWants).toEqual([["005930"]]);
  });

  test("자리가 없거나 넘치면 대체(허브)로 간다", () => {
    const r = rig();
    r.open();
    r.presence.set(["000660"]);
    r.open({ symbol: "035420", kind: "trades" });
    expect(r.engineSubs).toEqual([]);
    expect(r.fallbackFeeds.map((sub) => sub.request.symbol)).toEqual(["005930", "035420"]);
  });

  test("거래소별 체결과 엔진이 싣지 않는 종류는 자리가 있어도 대체로 가고 종목을 원하지 않는다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open({ symbol: "005930", kind: "trades", venue: "nxt" });
    r.open({ symbol: "005930", kind: "micro" });
    expect(r.engineSubs).toEqual([]);
    expect(r.fallbackFeeds).toHaveLength(2);
    r.clock.advance(100);
    expect(r.sentWants).toEqual([]);
  });

  test("구독하면 종목을 우선순위와 함께 원하고, 해지하면 뺀다", () => {
    const r = rig();
    const stop = r.open();
    r.clock.advance(60);
    expect(r.sentWants).toEqual([["005930"]]);
    stop();
    r.clock.advance(60);
    expect(r.sentWants).toEqual([["005930"], []]);
  });

  test("풀이 멈추면 바로 대체를 구독하고, 대체의 첫 frame이 오면 직결을 끊는다. 그동안 직결의 끊김 알림은 숨긴다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open();
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    r.engineSubs[0]!.handler(bookFrame(1));
    r.presence.set([]);
    expect(r.fallbackFeeds).toHaveLength(1);
    r.engineSubs[0]!.handler({ type: "link", stream: BOOK, live: false, atMs: 5 });
    r.engineSubs[0]!.handler(bookFrame(2));
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_book", "feed_book"]);
    expect(r.engineSubs[0]!.stopped).toBe(false);
    r.fallbackFeeds[0]!.handler({ type: "feed_subscribed", sub: "s1", kind: "book" });
    r.fallbackFeeds[0]!.handler({ type: "feed_book", sub: "s1", book: { t: 3, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null } });
    expect(r.engineSubs.every((sub) => sub.stopped)).toBe(true);
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_book", "feed_book", "feed_book"]);
    r.engineSubs[0]!.handler(bookFrame(9));
    expect(r.delivered).toHaveLength(4);
  });

  test("자리를 얻으면 직결로 갈아타되 새 원천의 첫 frame까지 옛 원천을 쓰고 이중 전달이 없다", () => {
    const r = rig();
    r.open();
    r.fallbackFeeds[0]!.handler({ type: "feed_subscribed", sub: "s1", kind: "book" });
    r.presence.set(["005930"]);
    expect(r.engineSubs.length).toBeGreaterThan(0);
    const direct = r.engineSubs[0]!;
    direct.handler({ type: "subscribed", stream: BOOK });
    r.fallbackFeeds[0]!.handler({ type: "feed_book", sub: "s1", book: { t: 1, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null } });
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_book"]);
    direct.handler(bookFrame(5));
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_book", "feed_book"]);
    r.fallbackFeeds[0]!.handler({ type: "feed_book", sub: "s1", book: { t: 2, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null } });
    expect(r.delivered).toHaveLength(3);
  });

  test("새 원천이 2초 안에 frame을 주지 않아도 옛 원천을 끊고 새 원천으로 넘어간다", () => {
    const r = rig();
    r.open();
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    r.clock.advance(HANDOVER_MAX_MS - 1);
    expect(r.fallbackFeeds[0]!.stopped).toBe(false);
    r.clock.advance(1);
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    r.engineSubs[0]!.handler(bookFrame(5));
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_book"]);
  });

  test("직결로 올리는 갈아타기는 5초 안에 되풀이하지 않고 기다렸다가 한다. 직결을 잃는 쪽은 바로 한다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open();
    r.engineSubs[0]!.handler(bookFrame(1));
    r.presence.set([]);
    r.fallbackFeeds[0]!.handler({ type: "feed_book", sub: "s1", book: { t: 1, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null } });
    const before = r.engineSubs.length;
    r.presence.set(["005930"]);
    expect(r.engineSubs).toHaveLength(before);
    r.clock.advance(UPGRADE_HYSTERESIS_MS - 1);
    expect(r.engineSubs).toHaveLength(before);
    r.clock.advance(1);
    expect(r.engineSubs.length).toBeGreaterThan(before);
  });

  test("해지하면 직결·대체 구독과 대기 중 구독이 모두 끊긴다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    const stop = r.open();
    r.presence.set([]);
    stop();
    expect(r.engineSubs.every((sub) => sub.stopped)).toBe(true);
    expect(r.fallbackFeeds.every((sub) => sub.stopped)).toBe(true);
    r.presence.set(["005930"]);
    expect(r.engineSubs).toHaveLength(2);
    expect(r.presence.listeners.size).toBe(0);
  });

  test("NXT 가능 종목의 krx·nxt 호가만 venueBook으로 등록하고 통합·비NXT·타 채널은 등록하지 않는다", () => {
    const r = rig();
    r.open({ symbol: "005930", kind: "book", venue: "nxt", nxtEnabled: true });
    r.open({ symbol: "000660", kind: "book", venue: "krx", nxtEnabled: true });
    r.open({ symbol: "035420", kind: "book", venue: "combined", nxtEnabled: true });
    r.open({ symbol: "051910", kind: "book", venue: "krx", nxtEnabled: false });
    r.open({ symbol: "005380", kind: "book", venue: "krx" });
    r.open({ symbol: "000270", kind: "trades", venue: "combined", nxtEnabled: true });
    directBarRoute(r.engine, r.fallbackBar, () => Promise.resolve({} as never), r.clock.deps).subscribe({ symbol: "006400", venue: "krx", period: "1m" }, "b1", () => {});
    directQuoteSource(r.engine, null, r.clock.deps).subscribe({ channel: "quote", venue: "krx", symbol: "035720" }, () => {});
    r.clock.advance(100);
    expect(r.sentVenueBooks).toEqual([
      [
        { symbol: "005930", venue: "nxt" },
        { symbol: "000660", venue: "krx" },
      ],
    ]);
  });
});

const emptyBook = { t: 3, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null };
const fallbackBook: FeedEvent = { type: "feed_book", sub: "s1", book: emptyBook };
const fallbackSubscribed: FeedEvent = { type: "feed_subscribed", sub: "s1", kind: "book" };
const fallbackLink = (live: boolean): FeedEvent => ({ type: "feed_link", sub: "s1", live, at: 7 });
const links = (events: FeedEvent[]) => events.flatMap((event) => (event.type === "feed_link" ? [event.live] : []));
const microtasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("직결 라우터(원천 교대와 끊김 상태)", () => {
  const engineRig = () => {
    const r = rig();
    const feed = new EngineFeed({ now: r.clock.deps.now });
    r.presence.subscribe(() => feed.setSeats(r.presence.seated, true));
    const route = directFeedRoute({ ...r.engine, feed }, { handles: () => true, subscribe: (request, _sub, handler) => { const sub = { request, handler, stopped: false }; r.fallbackFeeds.push(sub); return () => (sub.stopped = true); } }, r.clock.deps);
    return { ...r, feed, open: (request: FeedRequest = { symbol: "005930", kind: "book" }) => route.subscribe(request, "s1", (event) => r.delivered.push(event)) };
  };

  test("엔진이 라우터보다 먼저 자리 해제를 들어도 교대 중 직결의 끊김은 나가지 않는다", async () => {
    const r = engineRig();
    r.presence.set(["005930"]);
    r.open();
    await microtasks();
    r.presence.set([]);
    expect(r.fallbackFeeds).toHaveLength(1);
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.fallbackFeeds[0]!.handler(fallbackBook);
    expect(links(r.delivered)).toEqual([]);
  });

  test("새 원천이 갱신 없이 열리기만 해도 교대 중에는 끊김이 보이지 않는다", async () => {
    const r = engineRig();
    r.presence.set(["005930"]);
    r.open();
    await microtasks();
    r.presence.set([]);
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.clock.advance(HANDOVER_MAX_MS);
    expect(links(r.delivered)).toEqual([]);
  });

  test("새 원천이 2초 동안 아무 말이 없으면 옛 원천의 끊김을 알리고, 열리면 복구를 알린다", async () => {
    const r = engineRig();
    r.presence.set(["005930"]);
    r.open();
    await microtasks();
    r.presence.set([]);
    r.clock.advance(HANDOVER_MAX_MS - 1);
    expect(links(r.delivered)).toEqual([]);
    r.clock.advance(1);
    expect(links(r.delivered)).toEqual([false]);
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    expect(links(r.delivered)).toEqual([false, true]);
  });

  test("끊김을 알린 뒤 다른 원천으로 갈아타면 호가 갱신이 없어도 복구를 알린다", () => {
    const r = rig();
    r.open();
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.fallbackFeeds[0]!.handler(fallbackLink(false));
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    r.clock.advance(HANDOVER_MAX_MS);
    expect(links(r.delivered)).toEqual([false, true]);
  });

  test("같은 원천이 끊긴 뒤 다시 구독되면 복구를 알린다", () => {
    const r = rig();
    r.open();
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.fallbackFeeds[0]!.handler(fallbackLink(false));
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    expect(links(r.delivered)).toEqual([false, true]);
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    expect(links(r.delivered)).toEqual([false, true]);
  });

  test("새 원천도 끊겨 있으면 교대 뒤 끊김이 남는다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open();
    r.presence.set([]);
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.fallbackFeeds[0]!.handler(fallbackLink(false));
    r.clock.advance(HANDOVER_MAX_MS);
    expect(links(r.delivered).at(-1)).toBe(false);
  });

  test("대체가 realtime_limit로 거절한 뒤 직결이 호가 프레임 없이 subscribed만 보내면 2초를 기다리지 않고 바로 갈아타고 feed_subscribed를 전달한다", () => {
    const r = rig();
    r.open();
    r.fallbackFeeds[0]!.handler({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    expect(r.delivered).toEqual([{ type: "sub_error", sub: "s1", code: "realtime_limit" }]);
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(r.delivered).toEqual([
      { type: "sub_error", sub: "s1", code: "realtime_limit" },
      { type: "feed_subscribed", sub: "s1", kind: "book" },
    ]);
  });

  test("이미 구독된 뒤 직결 자리를 잃고 대체가 realtime_limit로 거절했다가 직결 자리를 되찾으면 프레임 없이도 feed_subscribed로 복구한다", () => {
    const r = rig();
    r.presence.set(["005930"]);
    r.open();
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    r.presence.set([]);
    r.fallbackFeeds[0]!.handler({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    r.clock.advance(HANDOVER_MAX_MS);
    expect(r.delivered.at(-1)).toEqual({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    const directBefore = r.engineSubs.length;
    r.presence.set(["005930"]);
    r.clock.advance(UPGRADE_HYSTERESIS_MS - HANDOVER_MAX_MS);
    expect(r.engineSubs.length).toBeGreaterThan(directBefore);
    r.engineSubs[directBefore]!.handler({ type: "subscribed", stream: BOOK });
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(r.delivered).toEqual([
      { type: "feed_subscribed", sub: "s1", kind: "book" },
      { type: "sub_error", sub: "s1", code: "realtime_limit" },
      { type: "feed_subscribed", sub: "s1", kind: "book" },
    ]);
  });

  test("직결 승격 대기 중 subscribed가 버퍼된 상태에서 대체가 sub_error를 보내면 오류를 숨기고 바로 feed_subscribed로 갈아탄다", () => {
    const r = rig();
    r.open();
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    expect(r.fallbackFeeds[0]!.stopped).toBe(false);
    expect(r.delivered).toEqual([]);
    r.fallbackFeeds[0]!.handler({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(r.delivered).toEqual([{ type: "feed_subscribed", sub: "s1", kind: "book" }]);
  });

  test("sub_error 뒤 feed_link(live: false)를 겪은 상태에서 직결이 subscribed를 보내면 feed_subscribed와 feed_link(live: true)를 모두 전달한다", () => {
    const r = rig();
    r.open();
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.fallbackFeeds[0]!.handler({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    r.fallbackFeeds[0]!.handler(fallbackLink(false));
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(r.delivered).toEqual([
      fallbackSubscribed,
      { type: "sub_error", sub: "s1", code: "realtime_limit" },
      fallbackLink(false),
      { type: "feed_subscribed", sub: "s1", kind: "book" },
      { type: "feed_link", sub: "s1", live: true, at: Math.floor(r.clock.now / 1000) },
    ]);
  });

  test("feed_link(live: false) 뒤 sub_error를 겪은 상태에서 직결이 subscribed를 보내면 feed_subscribed와 feed_link(live: true)를 모두 전달한다", () => {
    const r = rig();
    r.open();
    r.fallbackFeeds[0]!.handler(fallbackSubscribed);
    r.fallbackFeeds[0]!.handler(fallbackLink(false));
    r.fallbackFeeds[0]!.handler({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "subscribed", stream: BOOK });
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(r.delivered).toEqual([
      fallbackSubscribed,
      fallbackLink(false),
      { type: "sub_error", sub: "s1", code: "realtime_limit" },
      { type: "feed_subscribed", sub: "s1", kind: "book" },
      { type: "feed_link", sub: "s1", live: true, at: Math.floor(r.clock.now / 1000) },
    ]);
  });

  test.each([
    ["trades", { type: "trades", symbol: "005930", venue: "combined", prints: [{ atMs: 100_000, price: 70_000, quantity: 10, side: "buy", venue: "krx" }] }, "feed_trades"],
    ["program", { type: "program", symbol: "005930", rows: [{ atMs: 100_000, price: 70_000, sellQty: 1, sellAmountMw: 1, buyQty: 2, buyAmountMw: 2, netQty: 1, netQtyChange: 1, netAmountMw: 1, netAmountChangeMw: 1 }] }, "feed_program"],
  ] as const)("%s가 대체에서 직결로 올라갈 때 직결의 첫 줄이 올 때까지 대체를 붙든다", async (kind, first, delivered) => {
    const r = engineRig();
    r.open({ symbol: "005930", kind });
    r.fallbackFeeds[0]!.handler({ type: "feed_subscribed", sub: "s1", kind });
    r.presence.set(["005930"]);
    await microtasks();
    expect(r.fallbackFeeds[0]!.stopped).toBe(false);
    r.feed.receiveMarket([first]);
    expect(r.fallbackFeeds[0]!.stopped).toBe(true);
    expect(types(r.delivered)).toEqual(["feed_subscribed", delivered]);
  });

  test("체결이 직결에서 대체로 내려갈 때 직결이 끊긴 채 대체가 구독 확인을 보내면 직결을 바로 놓고 늦게 온 직결 체결은 버린다", () => {
    const r = rig();
    const tradesRef: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
    r.presence.set(["005930"]);
    r.open({ symbol: "005930", kind: "trades" });
    r.engineSubs[0]!.handler({ type: "subscribed", stream: tradesRef });
    r.presence.set([]);
    r.engineSubs[0]!.handler({ type: "link", stream: tradesRef, live: false, atMs: r.clock.now, cause: "source_interrupted" });
    expect(r.fallbackFeeds).toHaveLength(1);
    r.fallbackFeeds[0]!.handler({ type: "feed_subscribed", sub: "s1", kind: "trades" });
    expect(r.engineSubs[0]!.stopped).toBe(true);
    r.engineSubs[0]!.handler({
      type: "frame",
      stream: tradesRef,
      frame: {
        kind: "delta",
        venue: "combined",
        symbol: 0,
        sequence: 1,
        body: { channel: "trades", data: [{ atMs: 100_000, price: 70_000, quantity: 10, side: "buy", venue: "krx" }] },
      },
    });
    r.fallbackFeeds[0]!.handler({
      type: "feed_trades",
      sub: "s1",
      seq: 1,
      trades: [{ t: 100, price: 70_000, qty: 10, venue: "krx", strength: null }],
    });
    expect(types(r.delivered)).toEqual(["feed_subscribed", "feed_trades"]);
  });
});

describe("직결 라우터(분봉)", () => {
  const key = (period: SeriesKey["period"], venue: SeriesKey["venue"] = "combined"): SeriesKey => ({ symbol: "005930", venue, period });

  test("자리가 있는 종목의 통합·KRX·NXT 봉은 자리 하나로 직결에서 받고, 지수 봉은 대체로 간다", () => {
    const r = rig();
    const route = directBarRoute(r.engine, r.fallbackBar, () => Promise.resolve({} as never), r.clock.deps);
    r.presence.set(["005930"]);
    route.subscribe(key("1m"), "b1", () => {});
    route.subscribe({ symbol: "KOSPI", venue: null, period: "1m" }, "b2", () => {});
    route.subscribe(key("1m", "krx"), "b3", () => {});
    route.subscribe(key("D", "nxt"), "b4", () => {});
    expect(r.engineSubs.map((sub) => sub.ref)).toEqual([BARS, { ...BARS, venue: "krx" }, { ...BARS, venue: "nxt" }]);
    expect(r.fallbackBars.map((sub) => sub.key.symbol + sub.key.venue)).toEqual(["KOSPInull"]);
    r.clock.advance(1_000);
    expect(r.sentWants.at(-1)).toEqual(["005930"]);
  });

  test("직결이 끊기면 거래소별 봉은 대체로 넘어간다", () => {
    const r = rig();
    const route = directBarRoute(r.engine, r.fallbackBar, () => Promise.resolve({} as never), r.clock.deps);
    r.presence.set(["005930"]);
    route.subscribe(key("1m", "krx"), "b1", () => {});
    expect(r.fallbackBars).toHaveLength(0);
    r.presence.set([]);
    expect(r.fallbackBars.map((sub) => sub.key.venue)).toEqual(["krx"]);
    r.fallbackBars[0]!.handler({ type: "subscribed", sub: "b1", seq: 1, current: bar(120, 7) });
    expect(r.engineSubs[0]!.stopped).toBe(true);
  });

  test("갈아탈 때 두 번째 subscribed는 현재 봉을 bar로 바꿔 보낸다", () => {
    const r = rig();
    const route = directBarRoute(r.engine, r.fallbackBar, () => Promise.resolve({} as never), r.clock.deps);
    const got: SubEvent[] = [];
    route.subscribe(key("1m"), "b1", (event) => got.push(event));
    r.fallbackBars[0]!.handler({ type: "subscribed", sub: "b1", seq: 1, current: bar(120, 7) });
    r.presence.set(["005930"]);
    expect(r.engineSubs).toHaveLength(1);
    r.engineSubs[0]!.handler({ type: "frame", stream: BARS, frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "bars", data: { coveredFromMs: 120_000, bars: [{ startMs: 120_000, open: 7, high: 9, low: 7, close: 9, volume: 2 }] } } } });
    expect(got.map((event) => event.type)).toEqual(["subscribed", "bar"]);
    expect(got[1]).toMatchObject({ bar: { t: 120, c: 9 } });
    expect(r.fallbackBars[0]!.stopped).toBe(true);
  });

  test.each([
    ["다른 구간이면 다시 받으라고 알린 뒤 봉을 보낸다", 180_000, ["subscribed", "resync", "bar"]],
    ["같은 구간이면 봉만 잇는다", 120_000, ["subscribed", "bar"]],
  ] as const)("갈아탄 뒤 첫 봉이 마지막으로 보낸 봉과 %s", (_label, startMs, expected) => {
    const r = rig();
    const route = directBarRoute(r.engine, r.fallbackBar, () => Promise.resolve({} as never), r.clock.deps);
    const got: SubEvent[] = [];
    route.subscribe(key("1m"), "b1", (event) => got.push(event));
    r.fallbackBars[0]!.handler({ type: "subscribed", sub: "b1", seq: 1, current: bar(120, 7) });
    r.presence.set(["005930"]);
    r.engineSubs[0]!.handler({ type: "frame", stream: BARS, frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "bars", data: { coveredFromMs: startMs, bars: [{ startMs, open: 7, high: 9, low: 7, close: 9, volume: 2 }] } } } });
    expect(got.map((event) => event.type)).toEqual(expected);
  });

  test("대체가 realtime_limit로 거절한 뒤 직결이 봉 프레임 없이 subscribed만 보내면 2초를 기다리지 않고 바로 갈아타고 subscribed를 전달한다", () => {
    for (const period of ["1m", "D"] as const) {
      const r = rig();
      const emptyPast = () => Promise.resolve({ symbol: "005930", venue: "combined" as const, period, bars: [], current: null, nextBefore: null, seq: null });
      const route = directBarRoute(r.engine, r.fallbackBar, emptyPast, r.clock.deps);
      const got: SubEvent[] = [];
      route.subscribe(key(period), "b1", (event) => got.push(event));
      r.fallbackBars[0]!.handler({ type: "sub_error", sub: "b1", code: "realtime_limit" });
      expect(got).toEqual([{ type: "sub_error", sub: "b1", code: "realtime_limit" }]);
      r.presence.set(["005930"]);
      r.engineSubs[0]!.handler({ type: "subscribed", stream: BARS });
      expect(r.fallbackBars[0]!.stopped).toBe(true);
      expect(got).toEqual([
        { type: "sub_error", sub: "b1", code: "realtime_limit" },
        { type: "subscribed", sub: "b1", seq: UNSEQUENCED_HUB_BAR, current: null },
      ]);
    }
  });

  test("이미 구독된 뒤 직결 자리를 잃고 대체가 realtime_limit로 거절했다가 직결 자리를 되찾으면 봉 프레임 없이도 subscribed로 복구한다", () => {
    for (const period of ["1m", "D"] as const) {
      const r = rig();
      const emptyPast = () => Promise.resolve({ symbol: "005930", venue: "combined" as const, period, bars: [], current: null, nextBefore: null, seq: null });
      const route = directBarRoute(r.engine, r.fallbackBar, emptyPast, r.clock.deps);
      const got: SubEvent[] = [];
      r.presence.set(["005930"]);
      route.subscribe(key(period), "b1", (event) => got.push(event));
      r.engineSubs[0]!.handler({ type: "subscribed", stream: BARS });
      r.presence.set([]);
      r.fallbackBars[0]!.handler({ type: "sub_error", sub: "b1", code: "realtime_limit" });
      r.clock.advance(HANDOVER_MAX_MS);
      r.presence.set(["005930"]);
      r.clock.advance(UPGRADE_HYSTERESIS_MS - HANDOVER_MAX_MS);
      r.engineSubs[1]!.handler({ type: "subscribed", stream: BARS });
      expect(r.fallbackBars[0]!.stopped).toBe(true);
      expect(got).toEqual([
        { type: "subscribed", sub: "b1", seq: UNSEQUENCED_HUB_BAR, current: null },
        { type: "sub_error", sub: "b1", code: "realtime_limit" },
        { type: "subscribed", sub: "b1", seq: UNSEQUENCED_HUB_BAR, current: null },
      ]);
    }
  });
});

describe("직결 라우터(quote)", () => {
  const QUOTE: StreamRef = { channel: "quote", venue: "combined", symbol: "005930" };
  const quoteFrame = (price: number): HubEvent => ({
    type: "frame",
    stream: QUOTE,
    frame: {
      kind: "snapshot",
      venue: "combined",
      symbol: 0,
      sequence: 1,
      body: {
        channel: "quote",
        data: { atMs: 1_795_000_005_000, price, previousClose: 70_000, open: 70_000, high: price, low: 70_000, volume: 100, tradedWon: 0 },
      },
    },
  });

  test("직결 link 끊김이 presence 갱신보다 먼저 와도 무관한 presence 알림으로 끊긴 직결에 되튀지 않고, 자리 내려갔다 복구되면 히스테리시스 뒤 복귀한다", () => {
    const r = rig();
    const fallbackSubs: { ref: StreamRef; handler: (event: HubEvent) => void; stopped: boolean }[] = [];
    const fallback: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref, handler) => {
        const sub = { ref, handler, stopped: false };
        fallbackSubs.push(sub);
        return () => (sub.stopped = true);
      },
    };
    const source = directQuoteSource(r.engine, fallback, r.clock.deps);
    const events: HubEvent[] = [];
    r.presence.set(["005930"]);
    source.subscribe(QUOTE, (event) => events.push(event));
    expect(r.engineSubs).toHaveLength(1);
    expect(fallbackSubs).toHaveLength(0);

    r.engineSubs[0]!.handler({ type: "link", stream: QUOTE, live: false, atMs: 10 });
    expect(fallbackSubs).toHaveLength(1);
    fallbackSubs[0]!.handler({ type: "subscribed", stream: QUOTE });
    expect(r.engineSubs[0]!.stopped).toBe(true);

    r.presence.set(["005930", "000660"]);
    r.clock.advance(UPGRADE_HYSTERESIS_MS);
    expect(r.engineSubs).toHaveLength(1);
    expect(fallbackSubs[0]!.stopped).toBe(false);

    r.presence.set([]);
    r.presence.set(["005930"]);
    expect(r.engineSubs).toHaveLength(2);
    expect(fallbackSubs[0]!.stopped).toBe(false);

    r.engineSubs[1]!.handler(quoteFrame(71_200));
    expect(fallbackSubs[0]!.stopped).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "frame", frame: { body: { channel: "quote", data: { price: 71_200 } } } });
  });

  test("직결 승격은 UPGRADE_HYSTERESIS_MS를 지키고, fallback이 없으면 unsupported_stream 거절을 낸다", () => {
    const r = rig();
    const source = directQuoteSource(r.engine, null, r.clock.deps);
    const events: HubEvent[] = [];
    r.presence.set(["005930"]);
    source.subscribe(QUOTE, (event) => events.push(event));
    r.engineSubs[0]!.handler({ type: "subscribed", stream: QUOTE });

    r.presence.set([]);
    expect(events.at(-1)).toEqual({ type: "rejected", stream: QUOTE, reason: "unsupported_stream" });
    expect(r.engineSubs[0]!.stopped).toBe(true);

    r.presence.set(["005930"]);
    expect(r.engineSubs).toHaveLength(1);
    r.clock.advance(UPGRADE_HYSTERESIS_MS - 1);
    expect(r.engineSubs).toHaveLength(1);
    r.clock.advance(1);
    expect(r.engineSubs).toHaveLength(2);
    r.engineSubs[1]!.handler({ type: "subscribed", stream: QUOTE });
    expect(events.at(-1)).toEqual({ type: "subscribed", stream: QUOTE });
  });

  test("직결 승격 대기 중 fallback이 거절되고 이어서 pending 직결도 끊기면 숨겨 둔 fallback 거절을 전달한다", () => {
    const r = rig();
    const fallbackSubs: { ref: StreamRef; handler: (event: HubEvent) => void; stopped: boolean }[] = [];
    const fallback: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref, handler) => {
        const sub = { ref, handler, stopped: false };
        fallbackSubs.push(sub);
        return () => (sub.stopped = true);
      },
    };
    const source = directQuoteSource(r.engine, fallback, r.clock.deps);
    const events: HubEvent[] = [];
    source.subscribe(QUOTE, (event) => events.push(event));
    fallbackSubs[0]!.handler({ type: "subscribed", stream: QUOTE });

    r.presence.set(["005930"]);
    expect(r.engineSubs).toHaveLength(1);
    fallbackSubs[0]!.handler({ type: "rejected", stream: QUOTE, reason: "not_collected" });
    expect(events.some((event) => event.type === "rejected")).toBe(false);

    r.engineSubs[0]!.handler({ type: "link", stream: QUOTE, live: false, atMs: 20 });
    expect(r.engineSubs[0]!.stopped).toBe(true);
    expect(events.at(-1)).toEqual({ type: "rejected", stream: QUOTE, reason: "not_collected" });
  });

  test("directQuoteSource는 expected를 quote처럼 직결로 싣고 자리를 잃으면 허브로 넘긴다", () => {
    const r = rig();
    const EXPECTED: StreamRef = { channel: "expected", venue: "combined", symbol: "005930" };
    const fallbackSubs: { ref: StreamRef; handler: (event: HubEvent) => void; stopped: boolean }[] = [];
    const fallback: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref, handler) => {
        const sub = { ref, handler, stopped: false };
        fallbackSubs.push(sub);
        return () => (sub.stopped = true);
      },
    };
    const source = directQuoteSource(r.engine, fallback, r.clock.deps);
    const events: HubEvent[] = [];
    r.presence.set(["005930"]);
    source.subscribe(EXPECTED, (event) => events.push(event));
    expect(r.engine.wants.list()).toEqual(["005930"]);
    expect(r.engineSubs.map((sub) => sub.ref)).toEqual([EXPECTED]);
    expect(fallbackSubs).toHaveLength(0);

    r.engineSubs[0]!.handler({ type: "subscribed", stream: EXPECTED });
    r.engineSubs[0]!.handler({ type: "link", stream: EXPECTED, live: false, atMs: 10 });
    expect(fallbackSubs.map((sub) => sub.ref)).toEqual([EXPECTED]);
    fallbackSubs[0]!.handler({ type: "subscribed", stream: EXPECTED });
    fallbackSubs[0]!.handler({ type: "frame", stream: EXPECTED, frame: { kind: "snapshot", venue: "combined", symbol: 9, sequence: 1, body: { channel: "expected", data: { atMs: 20, price: 71_000, previousClose: 70_000 } } } });
    expect(r.engineSubs[0]!.stopped).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "frame", frame: { body: { channel: "expected", data: { price: 71_000 } } } });
  });

  test("directQuoteSource는 priority 기본값을 watch로 두고 지정한 priority와 fallback tier를 전달한다", () => {
    const r = rig();
    const fallbackSubs: { ref: StreamRef; options: SubscribeOptions | undefined }[] = [];
    const fallback: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref, _handler, options) => {
        fallbackSubs.push({ ref, options });
        return () => {};
      },
    };
    const source = directQuoteSource(r.engine, fallback, r.clock.deps);
    source.subscribe({ channel: "quote", venue: "combined", symbol: "000001" }, () => {}, { priority: WANT_PRIORITY.trades, tier: "heatmap" });
    source.subscribe({ channel: "quote", venue: "combined", symbol: "000002" }, () => {}, { tier: "watch" });
    r.engine.wants.add("000003", WANT_PRIORITY.other);

    expect(r.engine.wants.list()).toEqual(["000001", "000003", "000002"]);
    expect(fallbackSubs.map((sub) => [sub.ref.symbol, sub.options])).toEqual([
      ["000001", { tier: "heatmap" }],
      ["000002", { tier: "watch" }],
    ]);
  });

  test("directQuoteSource는 combined·krx·nxt quote만 직결로 싣고 모든 index는 직결 wants 없이 허브 대체로 보낸다", () => {
    const r = rig();
    const fallbackSubs: StreamRef[] = [];
    const fallback: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref) => {
        fallbackSubs.push(ref);
        return () => {};
      },
    };
    const source = directQuoteSource(r.engine, fallback, r.clock.deps);
    r.presence.set(["005930", "IDX:001", "IDX:101", "IDX:201"]);

    source.subscribe({ channel: "quote", venue: "combined", symbol: "005930" }, () => {});
    source.subscribe({ channel: "quote", venue: "krx", symbol: "005930" }, () => {});
    source.subscribe({ channel: "quote", venue: "nxt", symbol: "005930" }, () => {});
    source.subscribe({ channel: "index", venue: "combined", symbol: "IDX:001" }, () => {});
    source.subscribe({ channel: "index", venue: "combined", symbol: "IDX:101" }, () => {});
    source.subscribe({ channel: "index", venue: "combined", symbol: "IDX:201" }, () => {});
    source.subscribe({ channel: "index", venue: "krx", symbol: "IDX:001" }, () => {});

    expect(r.engine.wants.list()).toEqual(["005930"]);
    expect(r.engineSubs.map((sub) => sub.ref)).toEqual([
      { channel: "quote", venue: "combined", symbol: "005930" },
      { channel: "quote", venue: "krx", symbol: "005930" },
      { channel: "quote", venue: "nxt", symbol: "005930" },
    ]);
    expect(fallbackSubs).toEqual([
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", venue: "combined", symbol: "IDX:101" },
      { channel: "index", venue: "combined", symbol: "IDX:201" },
      { channel: "index", venue: "krx", symbol: "IDX:001" },
    ]);
  });

  test("directOnly가 켜져 있으면 좌석 없는 종목은 허브로 넘기지 않고 rejected로 마감하며 지수는 허브를 쓴다", () => {
    const r = rig();
    let directOnlyFlag = true;
    const engine: DirectEngine = {
      ...r.engine,
      presence: {
        direct: (symbol) => r.presence.direct(symbol),
        directOnly: () => directOnlyFlag,
        subscribe: (listener) => r.presence.subscribe(listener),
      },
    };
    const fallbackSubs: StreamRef[] = [];
    const fallback: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref, handler) => {
        fallbackSubs.push(ref);
        handler({ type: "subscribed", stream: ref });
        return () => {};
      },
    };
    const source = directQuoteSource(engine, fallback, r.clock.deps);
    const stockEvents: HubEvent[] = [];
    const indexEvents: HubEvent[] = [];

    source.subscribe({ channel: "quote", venue: "combined", symbol: "005930" }, (event) => stockEvents.push(event));
    source.subscribe({ channel: "index", venue: "combined", symbol: "IDX:001" }, (event) => indexEvents.push(event));

    expect(fallbackSubs).toEqual([{ channel: "index", venue: "combined", symbol: "IDX:001" }]);
    expect(stockEvents).toEqual([{ type: "rejected", stream: { channel: "quote", venue: "combined", symbol: "005930" }, reason: "subscription_limit" }]);
    expect(indexEvents).toEqual([{ type: "subscribed", stream: { channel: "index", venue: "combined", symbol: "IDX:001" } }]);

    directOnlyFlag = false;
    r.presence.set(["005930"]);
    expect(r.engineSubs.some((sub) => sub.ref.symbol === "005930")).toBe(true);
  });
});
