import { beforeEach, describe, expect, test } from "vitest";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { useRelayLimitsStore } from "../stores/relayLimits";
import { MarketSocket, type QuoteEvent } from "./marketSocket";
import type { HubFeed } from "./client";
import { createConnectedFeedHarness } from "./feedTestHarness";
import type { HubEvent, QuoteTier, StreamRef, SubscribeOptions } from "./protocol";
import { ACCOUNT_SYMBOL_QUOTA } from "./hub";
import { indexQuote, publicWatchRoute, stockQuote } from "./quotes";
import { HANDOVER_MAX_MS, UPGRADE_HYSTERESIS_MS, type DirectEngine } from "./router";
import { SeatWants, WANT_PRIORITY } from "./seats";
import { SEATS_PER_KEY } from "../vault-client/directFeedCopy";
import { wantedSymbols } from "../vault/symbolDemand";

class FakeClock {
  now = 100_000;
  timers: { at: number; run: () => void; live: boolean }[] = [];
  readonly deps = {
    now: () => this.now,
    setTimer: (run: () => void, ms: number) => {
      const timer = { at: this.now + ms, run, live: true };
      this.timers.push(timer);
      return timer;
    },
    clearTimer: (handle: unknown) => {
      (handle as { live: boolean }).live = false;
    },
  };
  advance(ms: number): void {
    this.now += ms;
    for (const timer of [...this.timers]) {
      if (timer.live && timer.at <= this.now) {
        timer.live = false;
        timer.run();
      }
    }
  }
}

function fakeFeed() {
  const subs: { ref: StreamRef; handler: (event: HubEvent) => void; options: SubscribeOptions | undefined; live: boolean }[] = [];
  const expected: typeof subs = [];
  const feed: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void, options?: SubscribeOptions) => {
      const sub = { ref, handler, options, live: true };
      (ref.channel === "expected" ? expected : subs).push(sub);
      return () => {
        sub.live = false;
      };
    },
  };
  return { feed, subs, expected };
}

function fakeDirect(initialSeats: readonly SymbolCode[] = []) {
  const clock = new FakeClock();
  const { feed, subs, expected } = fakeFeed();
  let seats = new Set<string>(initialSeats);
  const listeners = new Set<() => void>();
  const sentWants: (readonly string[])[] = [];
  let timer: (() => void) | null = null;
  const wants = new SeatWants(
    (demand) => sentWants.push(wantedSymbols(demand)),
    {
      setTimer: (run) => {
        timer = run;
        return 1;
      },
      clearTimer: () => {
        timer = null;
      },
    },
  );
  const engine: DirectEngine = {
    feed,
    presence: {
      direct: (symbol) => seats.has(symbol),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    wants,
  };
  const setSeats = (next: readonly SymbolCode[]) => {
    seats = new Set(next);
    for (const listener of [...listeners]) listener();
  };
  const flushWants = () => {
    const run = timer;
    timer = null;
    run?.();
  };
  return { clock, engine, subs, expected, listeners, sentWants, setSeats, flushWants };
}

const sampleQuoteState = (overrides: Partial<QuoteState> = {}): QuoteState => ({
  atMs: 1_795_000_005_900,
  price: 71_500,
  previousClose: 70_000,
  open: 70_200,
  high: 71_800,
  low: 70_100,
  volume: 1_234_567,
  tradedWon: 88_271_500_000,
  ...overrides,
});

beforeEach(() => {
  useRelayLimitsStore.setState({ reasons: {} });
});

describe("지수 현재가 변환", () => {
  test("centi 지수 값을 원·소수점 둘째 자리와 등락률로 바꾼다", () => {
    const quote = indexQuote("IDX:001", { atMs: 1_795_000_001_900, levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 456_789 });
    expect(quote).toEqual({
      symbol: "IDX:001",
      price: 2543.21,
      change: -12.34,
      changeRate: (-1_234 / 255_555) * 100,
      volume: 456_789,
      t: 1_795_000_001,
      source: "realtime",
      venue: null,
    });
  });

  test("changeCenti가 null이면 직전 기준가를 쓰고 기준가가 없거나 0 이하이면 무시한다", () => {
    expect(indexQuote("IDX:001", { atMs: 1_000, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 10 })).toBeNull();
    expect(indexQuote("IDX:001", { atMs: 1_000, levelCenti: 100, changeCenti: 100, cumulativeVolume: 10 })).toBeNull();
    expect(indexQuote("IDX:001", { atMs: 2_000, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 20 }, 255_555)).toEqual({
      symbol: "IDX:001",
      price: 2544,
      change: -11.55,
      changeRate: (-1_155 / 255_555) * 100,
      volume: 20,
      t: 2,
      source: "realtime",
      venue: null,
    });
  });
});

describe("주식 현재가 변환", () => {
  test("QuoteState를 실시간 Quote로 바꾸고 거래대금이 양수면 백만원 단위로 반올림한다", () => {
    expect(stockQuote("005930", sampleQuoteState())).toEqual({
      symbol: "005930",
      price: 71_500,
      change: 1_500,
      changeRate: (1_500 / 70_000) * 100,
      volume: 1_234_567,
      t: 1_795_000_005,
      source: "realtime",
      venue: "combined",
      tradedMillionWon: 88_272,
      open: 70_200,
      high: 71_800,
      low: 70_100,
    });
  });

  test("시가·고가·저가가 0 이하이면 Quote에서 생략하고 양수인 값만 옮긴다", () => {
    const omitted = stockQuote("005930", sampleQuoteState({ open: 0, high: 0, low: 0, tradedWon: 0 }));
    expect(omitted).not.toBeNull();
    expect("open" in omitted!).toBe(false);
    expect("high" in omitted!).toBe(false);
    expect("low" in omitted!).toBe(false);

    const partial = stockQuote("005930", sampleQuoteState({ open: 70_200, high: 0, low: -1, tradedWon: 0 }));
    expect(partial?.open).toBe(70_200);
    expect("high" in partial!).toBe(false);
    expect("low" in partial!).toBe(false);
  });

  test("현재가가 0 이하이면 무시하고 기준가가 0 이하인 체결가는 기준가 없이 실시간 Quote로 만든다", () => {
    expect(stockQuote("005930", sampleQuoteState({ price: 0 }))).toBeNull();
    expect(stockQuote("005930", sampleQuoteState({ price: -100 }))).toBeNull();
    expect(stockQuote("005930", sampleQuoteState({ price: 72_500, previousClose: 0, volume: 0, tradedWon: 0 }))).toEqual({
      symbol: "005930",
      price: 72_500,
      change: 0,
      changeRate: 0,
      volume: 0,
      t: 1_795_000_005,
      source: "realtime",
      venue: "combined",
      open: 70_200,
      high: 71_800,
      low: 70_100,
    });
    const quote = stockQuote("005930", sampleQuoteState({ tradedWon: 0 }));
    expect(quote).not.toBeNull();
    expect("tradedMillionWon" in quote!).toBe(false);
  });

  test("기준가 없는 직결 주식 프레임은 withoutPreviousClose와 함께 내보내고 같은 날 기준가를 받으면 이어서 쓴다", () => {
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: null, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930"], "combined", (event) => emitted.push(event));
    const sub = direct.subs[0]!;
    sub.handler({
      type: "frame",
      stream: sub.ref,
      frame: {
        kind: "delta",
        venue: "combined",
        symbol: 0,
        sequence: 1,
        body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_001_000, price: 72_500, previousClose: 0, open: 0, high: 0, low: 0, volume: 0, tradedWon: 0 }) },
      },
    });
    expect(emitted).toEqual([
      {
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 72_500, change: 0, changeRate: 0, volume: 0, t: 1_795_000_001, source: "realtime", venue: "combined" }],
        withoutPreviousClose: ["005930"],
      },
    ]);

    sub.handler({
      type: "frame",
      stream: sub.ref,
      frame: {
        kind: "delta",
        venue: "combined",
        symbol: 0,
        sequence: 2,
        body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_002_000, price: 73_000, previousClose: 70_000, tradedWon: 0 }) },
      },
    });
    sub.handler({
      type: "frame",
      stream: sub.ref,
      frame: {
        kind: "delta",
        venue: "combined",
        symbol: 0,
        sequence: 3,
        body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_003_000, price: 73_500, previousClose: 0, volume: 0, tradedWon: 0 }) },
      },
    });
    expect(emitted.at(-1)).toEqual({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "005930", price: 73_500, change: 3_500, changeRate: (3_500 / 70_000) * 100, volume: 0, t: 1_795_000_003, source: "realtime", venue: "combined", open: 70_200, high: 71_800, low: 70_100 }],
    });
  });
});

describe("허브 관심종목 경로", () => {
  test("지수는 index 채널, 주식은 선택한 거래소의 quote 채널로 구독하고 전환 시 이전 거래소 프레임은 버린다", () => {
    const { feed, subs } = fakeFeed();
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: feed, direct: null });

    route.watch(["005930", "IDX:001", "IDX:101", "IDX:001", "000660"], "combined", (event) => emitted.push(event));
    expect(subs.map((s) => s.ref)).toEqual([
      { channel: "quote", venue: "combined", symbol: "005930" },
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", venue: "combined", symbol: "IDX:101" },
      { channel: "quote", venue: "combined", symbol: "000660" },
    ]);

    const samsung = subs[0]!;
    const kospi = subs[1]!;
    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 101, sequence: 1, body: { channel: "index", data: { atMs: 1_795_000_001_000, levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 100 } } },
    });
    samsung.handler({
      type: "frame",
      stream: samsung.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_002_000, tradedWon: 0 }) } },
    });

    route.watch(["005930", "IDX:001"], "krx", (event) => emitted.push(event));
    expect(subs[0]!.live).toBe(false);
    expect(subs[1]!.live).toBe(true);
    expect(subs[2]!.live).toBe(false);
    expect(subs[3]!.live).toBe(false);
    expect(subs[4]!.ref).toEqual({ channel: "quote", venue: "krx", symbol: "005930" });
    expect(subs[4]!.live).toBe(true);

    samsung.handler({
      type: "frame",
      stream: samsung.ref,
      frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_002_500, price: 79_900 }) } },
    });
    subs[4]!.handler({
      type: "frame",
      stream: subs[4]!.ref,
      frame: { kind: "snapshot", venue: "krx", symbol: 1, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_002_900, price: 71_300, volume: 0, tradedWon: 0 }) } },
    });
    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "delta", venue: "combined", symbol: 101, sequence: 2, body: { channel: "index", data: { atMs: 1_795_000_003_000, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 200 } } },
    });

    expect(emitted).toEqual([
      {
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "IDX:001", price: 2543.21, change: -12.34, changeRate: (-1_234 / 255_555) * 100, volume: 100, t: 1_795_000_001, source: "realtime", venue: null }],
      },
      {
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 71_500, change: 1_500, changeRate: (1_500 / 70_000) * 100, volume: 1_234_567, t: 1_795_000_002, source: "realtime", venue: "combined", open: 70_200, high: 71_800, low: 70_100 }],
      },
      {
        type: "quotes",
        venue: "krx",
        quotes: [{ symbol: "005930", price: 71_300, change: 1_300, changeRate: (1_300 / 70_000) * 100, volume: 0, t: 1_795_000_002, source: "realtime", venue: "krx", open: 70_200, high: 71_800, low: 70_100 }],
      },
      {
        type: "quotes",
        venue: "krx",
        quotes: [{ symbol: "IDX:001", price: 2544, change: -11.55, changeRate: (-1_155 / 255_555) * 100, volume: 200, t: 1_795_000_003, source: "realtime", venue: null }],
      },
    ]);

    route.watch(["IDX:001"], "nxt", (event) => emitted.push(event));
    expect(subs[4]!.live).toBe(false);
    route.watch([], "nxt", (event) => emitted.push(event));
    expect(subs[1]!.live).toBe(false);
  });

  test("스냅샷 재수신이나 KST 날짜 변경 시 이전 기준가를 버리고, routeWatch 해제 시 이전 구독을 정리한다", () => {
    const { feed, subs } = fakeFeed();
    const route = publicWatchRoute({ hub: feed, direct: null });
    const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
    const received: QuoteEvent[] = [];
    socket.onQuotes((event) => received.push(event));
    socket.setWatch(["IDX:001", "005930"], "combined");
    socket.routeWatch(route);

    const kospi = subs[0]!;
    const stock = subs[1]!;
    const day1 = Date.parse("2026-11-09T10:00:00+09:00");
    const day2 = Date.parse("2026-11-10T09:00:01+09:00");
    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "index", data: { atMs: day1, levelCenti: 250_000, changeCenti: 1_000, cumulativeVolume: 10 } } },
    });
    expect(received).toHaveLength(1);

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "index", data: { atMs: day2, levelCenti: 255_000, changeCenti: null, cumulativeVolume: 20 } } },
    });
    expect(received).toHaveLength(1);

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 3, body: { channel: "index", data: { atMs: day2 + 1_000, levelCenti: 255_000, changeCenti: 500, cumulativeVolume: 25 } } },
    });
    expect(received).toHaveLength(2);

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 4, body: { channel: "index", data: { atMs: day2 + 2_000, levelCenti: 255_100, changeCenti: null, cumulativeVolume: 30 } } },
    });
    expect(received).toHaveLength(2);

    socket.routeWatch(null);
    expect(kospi.live).toBe(false);
    expect(stock.live).toBe(false);
  });

  test("더 이른 시각의 지수 값은 스냅샷으로 와도 최신 값을 되돌리지 않는다", () => {
    const { feed, subs } = fakeFeed();
    const emitted: QuoteEvent[] = [];
    publicWatchRoute({ hub: feed, direct: null }).watch(["IDX:001"], "combined", (event) => emitted.push(event));
    const kospi = subs[0]!;
    const push = (kind: "snapshot" | "delta", clock: string, levelCenti: number, changeCenti: number | null) =>
      kospi.handler({ type: "frame", stream: kospi.ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "index", data: { atMs: Date.parse(`2026-11-09T${clock}+09:00`), levelCenti, changeCenti, cumulativeVolume: 10 } } } });
    push("snapshot", "14:00:00", 252_000, 2_000);
    push("snapshot", "10:00:00", 250_500, 500);
    expect(emitted).toHaveLength(1);
    push("delta", "14:00:01", 252_100, null);
    expect(emitted.at(-1)).toMatchObject({ quotes: [{ price: 2521, change: 21 }] });
  });

  test("무손실 숨김·복귀 뒤 캐시 하이드레이션이 와도 지수 baseCenti를 지우지 않고 후속 changeCenti:null 델타와 후발 탭을 정상 갱신한다", async () => {
    const INDEX: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
    const day1 = Date.parse("2026-11-09T10:00:00+09:00");
    const h = createConnectedFeedHarness();
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: h.feed, direct: null });
    route.watch(["IDX:001"], "combined", (event) => emitted.push(event));
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...INDEX, symbolId: 10, epoch: 11 });
    h.push({ kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "index", data: { atMs: day1, levelCenti: 250_000, changeCenti: 1_000, cumulativeVolume: 10 } } });
    h.push({ kind: "delta", venue: "combined", symbol: 10, sequence: 2, body: { channel: "index", data: { atMs: day1 + 1_000, levelCenti: 251_000, changeCenti: null, cumulativeVolume: 20 } } });

    h.hide();
    h.show();
    h.reply({ type: "subscribed", ...INDEX, symbolId: 12, epoch: 11 });
    h.push({ kind: "delta", venue: "combined", symbol: 12, sequence: 3, body: { channel: "index", data: { atMs: day1 + 2_000, levelCenti: 252_000, changeCenti: null, cumulativeVolume: 30 } } });

    expect(emitted.at(-1)).toEqual({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "IDX:001", price: 2520, change: 30, changeRate: (3_000 / 249_000) * 100, volume: 30, t: Math.floor((day1 + 2_000) / 1000), source: "realtime", venue: null }],
    });

    const lateTab = h.addTab();
    const lateEmitted: QuoteEvent[] = [];
    publicWatchRoute({ hub: lateTab.feed, direct: null }).watch(["IDX:001"], "combined", (event) => lateEmitted.push(event));
    expect(lateEmitted).toEqual([
      {
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "IDX:001", price: 2520, change: 30, changeRate: (3_000 / 249_000) * 100, volume: 30, t: Math.floor((day1 + 2_000) / 1000), source: "realtime", venue: null }],
      },
    ]);
  });

  test("허브가 quote 구독을 거절하면 watch_limited와 relayLimits를 기록하고 재구독·해제 시 해제하며 중복 알림이 없다", () => {
    const { feed, subs } = fakeFeed();
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: feed, direct: null });

    route.watch(["005930", "000660"], "combined", (event) => emitted.push(event));
    const samsung = subs[0]!;
    samsung.handler({ type: "rejected", stream: samsung.ref, reason: "not_collected" });
    samsung.handler({ type: "rejected", stream: samsung.ref, reason: "not_collected" });

    expect(emitted).toEqual([{ type: "watch_limited", symbols: ["005930"] }]);
    expect(useRelayLimitsStore.getState().reasons).toEqual({ "005930": "not_collected" });

    samsung.handler({ type: "subscribed", stream: samsung.ref });
    samsung.handler({
      type: "frame",
      stream: samsung.ref,
      frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 1, body: { channel: "quote", data: sampleQuoteState() } },
    });
    expect(emitted.filter((e) => e.type === "watch_limited")).toEqual([
      { type: "watch_limited", symbols: ["005930"] },
      { type: "watch_limited", symbols: [] },
    ]);
    expect(useRelayLimitsStore.getState().reasons).toEqual({});

    samsung.handler({ type: "rejected", stream: samsung.ref, reason: "subscription_limit" });
    expect(useRelayLimitsStore.getState().reasons).toEqual({ "005930": "over_quota" });
    route.stop();
    expect(useRelayLimitsStore.getState().reasons).toEqual({});
  });
});

describe("공개 모드 직결·허브 통합 관심종목 경로", () => {
  test("직결 좌석이 있는 주식은 직결 quote로 받고 끊기면 허브로 교대했다가 히스테리시스와 핸드오버를 거쳐 직결로 돌아온다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930", "IDX:001"], "combined", (event) => emitted.push(event));
    direct.flushWants();
    expect(direct.sentWants).toEqual([["005930"]]);
    expect(direct.subs.map((s) => s.ref)).toEqual([{ channel: "quote", venue: "combined", symbol: "005930" }]);
    expect(hub.subs.map((s) => s.ref)).toEqual([{ channel: "index", venue: "combined", symbol: "IDX:001" }]);
    expect(direct.listeners.size).toBe(3);

    direct.subs[0]!.handler({
      type: "frame",
      stream: direct.subs[0]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ price: 71_000 }) } },
    });
    expect(emitted.at(-1)).toMatchObject({ type: "quotes", quotes: [{ symbol: "005930", price: 71_000 }] });

    direct.setSeats([]);
    direct.subs[0]!.handler({ type: "link", stream: direct.subs[0]!.ref, live: false, atMs: 1_795_000_006_000 });
    expect(hub.subs.map((s) => s.ref)).toEqual([
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "quote", venue: "combined", symbol: "005930" },
    ]);
    expect(hub.subs[1]!.live).toBe(true);

    hub.subs[1]!.handler({
      type: "frame",
      stream: hub.subs[1]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ price: 72_000 }) } },
    });
    expect(direct.subs[0]!.live).toBe(false);
    expect(emitted.at(-1)).toMatchObject({ type: "quotes", quotes: [{ symbol: "005930", price: 72_000 }] });

    direct.setSeats(["005930"]);
    expect(direct.subs).toHaveLength(1);
    direct.clock.advance(UPGRADE_HYSTERESIS_MS - 1);
    expect(direct.subs).toHaveLength(1);
    direct.clock.advance(1);
    expect(direct.subs).toHaveLength(2);
    expect(hub.subs[1]!.live).toBe(true);

    direct.subs[1]!.handler({
      type: "frame",
      stream: direct.subs[1]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ price: 73_000 }) } },
    });
    expect(hub.subs[1]!.live).toBe(false);
    expect(direct.subs[1]!.live).toBe(true);
    expect(emitted.at(-1)).toMatchObject({ type: "quotes", quotes: [{ symbol: "005930", price: 73_000 }] });
    expect(emitted.filter((e) => e.type === "watch_limited")).toEqual([]);

    route.stop();
    expect(direct.listeners.size).toBe(0);
    direct.flushWants();
    expect(direct.sentWants.at(-1)).toEqual([]);
  });

  test("직결 link 끊김이 presence보다 먼저 와도 허브로 전환하고 무관한 presence 갱신에 끊긴 직결로 되튀지 않는다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930"], "combined", () => {});
    expect(direct.subs).toHaveLength(1);
    expect(hub.subs).toHaveLength(0);

    direct.subs[0]!.handler({ type: "link", stream: direct.subs[0]!.ref, live: false, atMs: 1_795_000_006_000 });
    expect(hub.subs).toHaveLength(1);
    expect(hub.subs[0]!.live).toBe(true);

    hub.subs[0]!.handler({ type: "subscribed", stream: hub.subs[0]!.ref });
    expect(direct.subs[0]!.live).toBe(false);

    direct.setSeats(["005930", "000660"]);
    direct.clock.advance(UPGRADE_HYSTERESIS_MS);
    expect(direct.subs).toHaveLength(1);
    expect(hub.subs[0]!.live).toBe(true);
  });

  const limitedChanges = (events: readonly QuoteEvent[]) => events.filter((event) => event.type === "watch_limited");

  test("직결 자리를 넘친 종목을 허브도 거절하면 watch_limited에 넣고, 직결 자리가 나면 해제한다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930", "000660"], "combined", (event) => emitted.push(event));
    expect(direct.subs.map((s) => s.ref.symbol)).toEqual(["005930"]);
    expect(hub.subs.map((s) => s.ref.symbol)).toEqual(["000660"]);

    hub.subs[0]!.handler({ type: "rejected", stream: hub.subs[0]!.ref, reason: "not_collected" });
    expect(limitedChanges(emitted)).toEqual([{ type: "watch_limited", symbols: ["000660"] }]);

    direct.setSeats(["005930", "000660"]);
    expect(direct.subs.map((s) => s.ref.symbol)).toEqual(["005930", "000660"]);
    direct.subs[1]!.handler({ type: "subscribed", stream: direct.subs[1]!.ref });
    expect(hub.subs[0]!.live).toBe(false);
    expect(limitedChanges(emitted)).toEqual([
      { type: "watch_limited", symbols: ["000660"] },
      { type: "watch_limited", symbols: [] },
    ]);

    direct.setSeats(["005930"]);
    direct.clock.advance(HANDOVER_MAX_MS);
    expect(direct.subs[1]!.live).toBe(false);
    expect(hub.subs).toHaveLength(2);
  });

  test("허브와 직결이 모두 없으면 감시 종목 전부를 watch_limited로 한 번만 알린다", () => {
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: null, direct: null });

    route.watch(["005930", "IDX:001"], "combined", (event) => emitted.push(event));
    route.watch(["IDX:001", "005930"], "combined", (event) => emitted.push(event));
    expect(limitedChanges(emitted)).toEqual([{ type: "watch_limited", symbols: ["005930", "IDX:001"] }]);

    route.watch([], "combined", (event) => emitted.push(event));
    expect(limitedChanges(emitted)).toEqual([
      { type: "watch_limited", symbols: ["005930", "IDX:001"] },
      { type: "watch_limited", symbols: [] },
    ]);
  });

  test("거래소를 바꿔도 직결 wants와 presence 구독을 유지하며 새 거래소 quote로 겹쳐 전환한다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930"], "combined", (event) => emitted.push(event));
    direct.flushWants();
    expect(direct.sentWants).toEqual([["005930"]]);
    expect(direct.listeners.size).toBe(2);

    route.watch(["005930"], "krx", (event) => emitted.push(event));
    direct.flushWants();
    expect(direct.engine.wants.list()).toEqual(["005930"]);
    expect(direct.sentWants).toEqual([["005930"]]);
    expect(direct.listeners.size).toBe(2);
    expect(direct.subs[0]!.live).toBe(false);
    expect(direct.subs[1]!.ref).toEqual({ channel: "quote", venue: "krx", symbol: "005930" });
    expect(direct.subs[1]!.live).toBe(true);
    expect(emitted).toEqual([]);
  });

  test("키 사용자가 창 10개·관심 200개를 열면 SeatWants는 창→관심 순이고, 좌석 198개 밖 관심 12개만 watch_limited가 된다", () => {
    const sym = (n: number) => String(n).padStart(6, "0");
    const windowSymbols = Array.from({ length: 10 }, (_, i) => sym(i));
    const watchSymbols = Array.from({ length: 200 }, (_, i) => sym(100 + i));
    const seated = [...windowSymbols, ...watchSymbols.slice(0, SEATS_PER_KEY - 10)];
    const direct = fakeDirect(seated);
    for (const symbol of windowSymbols) direct.engine.wants.add(symbol, WANT_PRIORITY.book);

    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: null, direct: direct.engine, deps: direct.clock.deps });
    const tiers = new Map<SymbolCode, QuoteTier>(watchSymbols.map((code) => [code, "watch"] as const));
    route.watch(watchSymbols, "combined", (event) => emitted.push(event), tiers);
    direct.flushWants();

    expect(direct.sentWants).toEqual([[...windowSymbols, ...watchSymbols]]);
    expect(limitedChanges(emitted)).toEqual([{ type: "watch_limited", symbols: watchSymbols.slice(SEATS_PER_KEY - 10).sort() }]);
  });

  test("키 사용자의 히트맵 250종목은 직결 wants·직결 feed에 절대 들어가지 않고 허브에만 tier heatmap으로 최대 100종목 구독된다", async () => {
    const sym = (n: number) => String(n).padStart(6, "0");
    const heatmapSymbols = Array.from({ length: 250 }, (_, i) => sym(i));
    const h = createConnectedFeedHarness();
    const direct = fakeDirect(heatmapSymbols);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: h.feed, direct: direct.engine, deps: direct.clock.deps });
    const tiers = new Map<SymbolCode, QuoteTier>(heatmapSymbols.map((code) => [code, "heatmap"]));

    route.watch(heatmapSymbols, "combined", (event) => emitted.push(event), tiers);
    await h.flush();
    h.open();
    direct.flushWants();

    expect(direct.engine.wants.list()).toEqual([]);
    expect(direct.subs).toEqual([]);
    expect(direct.expected).toEqual([]);
    const subscribed = h.sent().filter((m) => m.type === "subscribe");
    for (const channel of ["quote", "expected"]) expect(subscribed.filter((m) => m.channel === channel)).toHaveLength(ACCOUNT_SYMBOL_QUOTA);
    const limited = emitted.filter((e) => e.type === "watch_limited").at(-1);
    expect(limited).toEqual({ type: "watch_limited", symbols: heatmapSymbols.slice(ACCOUNT_SYMBOL_QUOTA).sort() });
  });

  test("키 없는 사용자가 창·관심·히트맵 100초과를 열면 실제 FeedHub가 히트맵부터 잘라 100종목 이하만 구독한다", async () => {
    const sym = (n: number) => String(n).padStart(6, "0");
    const windowSymbols = Array.from({ length: 10 }, (_, i) => sym(i));
    const watchSymbols = Array.from({ length: 70 }, (_, i) => sym(100 + i));
    const heatmapSymbols = Array.from({ length: 40 }, (_, i) => sym(500 + i));

    const h = createConnectedFeedHarness();
    for (const symbol of windowSymbols) h.feed.subscribe({ channel: "book", venue: "combined", symbol }, () => {});
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: h.feed, direct: null });
    const tiers = new Map<SymbolCode, QuoteTier>([
      ...watchSymbols.map((code) => [code, "watch"] as const),
      ...heatmapSymbols.map((code) => [code, "heatmap"] as const),
    ]);
    route.watch([...watchSymbols, ...heatmapSymbols], "combined", (event) => emitted.push(event), tiers);
    await h.flush();
    h.open();

    const subscribedSymbols = new Set(h.sent().filter((m) => m.type === "subscribe").map((m) => m.symbol));
    expect(subscribedSymbols.size).toBe(ACCOUNT_SYMBOL_QUOTA);
    for (const symbol of [...windowSymbols, ...watchSymbols]) expect(subscribedSymbols.has(symbol)).toBe(true);
    const limited = emitted.filter((e) => e.type === "watch_limited").at(-1);
    expect(limited?.type === "watch_limited" ? limited.symbols : []).toHaveLength(20);
    expect(limited?.type === "watch_limited" ? limited.symbols.every((s) => heatmapSymbols.includes(s)) : false).toBe(true);
  });

  test("종목 tier가 heatmap에서 watch로 올라가면 직결 SeatWants에 들어가고 허브 tier가 함께 승격된다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect([]);
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["000001", "000002"], "combined", () => {}, new Map<SymbolCode, QuoteTier>([["000001", "heatmap"], ["000002", "watch"]]));
    expect(direct.engine.wants.list()).toEqual(["000002"]);
    expect(hub.subs.map((s) => [s.ref.symbol, s.options?.tier, s.live])).toEqual([
      ["000001", "heatmap", true],
      ["000002", "watch", true],
    ]);

    route.watch(["000001", "000002"], "combined", () => {}, new Map<SymbolCode, QuoteTier>([["000001", "watch"], ["000002", "heatmap"]]));
    expect(direct.engine.wants.list()).toEqual(["000001"]);
    expect(hub.subs.filter((s) => s.live).map((s) => [s.ref.symbol, s.options?.tier])).toEqual([
      ["000001", "watch"],
      ["000002", "heatmap"],
    ]);
  });

  test("허브에 hold된 종목이 heatmap에서 watch로 바뀌어도 여전히 hold 상태면 watch_limited를 유지한다", async () => {
    const sym = (n: number) => String(n).padStart(6, "0");
    const watchSymbols = Array.from({ length: ACCOUNT_SYMBOL_QUOTA }, (_, i) => sym(i));
    const extraSymbol = sym(ACCOUNT_SYMBOL_QUOTA);
    const h = createConnectedFeedHarness();
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: h.feed, direct: null });

    const initialTiers = new Map<SymbolCode, QuoteTier>([
      ...watchSymbols.map((code) => [code, "watch"] as const),
      [extraSymbol, "heatmap"],
    ]);
    route.watch([...watchSymbols, extraSymbol], "combined", (event) => emitted.push(event), initialTiers);
    await h.flush();
    h.open();
    expect(emitted.filter((e) => e.type === "watch_limited").at(-1)).toEqual({ type: "watch_limited", symbols: [extraSymbol] });

    const nextTiers = new Map<SymbolCode, QuoteTier>([
      ...watchSymbols.map((code) => [code, "watch"] as const),
      [extraSymbol, "watch"],
    ]);
    route.watch([...watchSymbols, extraSymbol], "combined", (event) => emitted.push(event), nextTiers);
    expect(emitted.filter((e) => e.type === "watch_limited").at(-1)).toEqual({ type: "watch_limited", symbols: [extraSymbol] });
    expect(useRelayLimitsStore.getState().reasons[extraSymbol]).toBe("over_quota");
  });

  test("KRX와 NXT로 전환하면 해당 거래소 quote 채널을 구독하고 watch_limited를 내지 않는다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930"], "krx", (event) => emitted.push(event));
    expect(direct.subs.map((s) => s.ref)).toEqual([{ channel: "quote", venue: "krx", symbol: "005930" }]);
    expect(emitted.filter((e) => e.type === "watch_limited")).toEqual([]);
    direct.subs[0]!.handler({
      type: "frame",
      stream: direct.subs[0]!.ref,
      frame: { kind: "snapshot", venue: "krx", symbol: 0, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ atMs: 1_795_000_001_000, price: 71_400, volume: 0, tradedWon: 0 }) } },
    });
    expect(emitted.at(-1)).toEqual({
      type: "quotes",
      venue: "krx",
      quotes: [{ symbol: "005930", price: 71_400, change: 1_400, changeRate: (1_400 / 70_000) * 100, volume: 0, t: 1_795_000_001, source: "realtime", venue: "krx", open: 70_200, high: 71_800, low: 70_100 }],
    });

    route.watch(["005930"], "nxt", (event) => emitted.push(event));
    expect(direct.subs[0]!.live).toBe(false);
    expect(direct.subs[1]!.ref).toEqual({ channel: "quote", venue: "nxt", symbol: "005930" });
    expect(direct.subs[1]!.live).toBe(true);
    expect(emitted.filter((e) => e.type === "watch_limited")).toEqual([]);
  });

  const expectedFrame = (sub: ReturnType<typeof fakeFeed>["expected"][number], atMs: number, price: number, previousClose = 0): void =>
    sub.handler({
      type: "frame",
      stream: sub.ref,
      frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "expected", data: { atMs, price, previousClose } } },
    });
  const liveExpected = (source: Pick<ReturnType<typeof fakeFeed>, "expected">): StreamRef[] => source.expected.filter((sub) => sub.live).map((sub) => sub.ref);
  const expectedOf = (symbol: SymbolCode): StreamRef => ({ channel: "expected", venue: "combined", symbol });
  const expectedEvents = (events: readonly QuoteEvent[]) => events.filter((event) => event.type === "expected_price");
  const endedSymbols = (events: readonly QuoteEvent[]): SymbolCode[] => events.flatMap((event) => (event.type === "expected_price_ended" ? [event.symbol] : []));

  test("직결 자리의 예상체결가는 0보다 클 때만 앱 거래소의 예상체결가로 내보낸다", () => {
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: null, direct: direct.engine, deps: direct.clock.deps });
    route.watch(["005930"], "krx", (event) => emitted.push(event));
    expectedFrame(direct.expected[0]!, 1_795_000_002_900, 0);
    expectedFrame(direct.expected[0]!, 1_795_000_003_900, 71_900);
    expect(expectedEvents(emitted)).toEqual([{ type: "expected_price", venue: "krx", symbol: "005930", price: 71_900, previousClose: 0, t: 1_795_000_003 }]);
  });

  test("키 없는 사용자는 허브의 예상체결가와 전일 종가를 시세와 같은 단계로 받는다", () => {
    const hub = fakeFeed();
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: hub.feed, direct: null });
    route.watch(["005930", "000660"], "combined", (event) => emitted.push(event), new Map<SymbolCode, QuoteTier>([["000660", "heatmap"]]));
    expect(hub.expected.map((sub) => [sub.ref, sub.options?.tier])).toEqual([
      [expectedOf("005930"), "watch"],
      [expectedOf("000660"), "heatmap"],
    ]);
    expectedFrame(hub.expected[1]!, 1_795_000_003_900, 71_900, 70_000);
    expect(expectedEvents(emitted)).toEqual([{ type: "expected_price", venue: "combined", symbol: "000660", price: 71_900, previousClose: 70_000, t: 1_795_000_003 }]);
  });

  test("예상체결가 구독은 시세 구독과 함께 열리고 닫히며 NXT와 지수에는 열지 않는다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });
    const watch = (symbols: SymbolCode[], venue: Venue, heatmap: SymbolCode[] = []) => route.watch(symbols, venue, () => {}, new Map<SymbolCode, QuoteTier>(heatmap.map((code) => [code, "heatmap"])));
    const live = () => [...liveExpected(direct), ...liveExpected(hub)];

    watch(["005930", "000660", "IDX:001"], "combined", ["000660"]);
    expect(live()).toEqual([expectedOf("005930"), expectedOf("000660")]);
    watch(["005930"], "combined", ["005930"]);
    expect(liveExpected(direct)).toEqual([]);
    expect(liveExpected(hub)).toEqual([expectedOf("005930")]);
    watch(["005930"], "nxt");
    expect(live()).toEqual([]);
    watch(["005930"], "krx");
    expect(live()).toEqual([expectedOf("005930")]);
    route.stop();
    expect(live()).toEqual([]);
  });

  test("예상체결가 구독이 끊기거나 거절되면 끝났다고 알리고 줄은 제한으로 표시하지 않는다", () => {
    const hub = fakeFeed();
    const emitted: QuoteEvent[] = [];
    publicWatchRoute({ hub: hub.feed, direct: null }).watch(["005930"], "combined", (event) => emitted.push(event));
    const sub = hub.expected[0]!;
    sub.handler({ type: "subscribed", stream: sub.ref });
    sub.handler({ type: "link", stream: sub.ref, live: true, atMs: 1_795_000_001_000 });
    expect(endedSymbols(emitted)).toEqual([]);
    sub.handler({ type: "link", stream: sub.ref, live: false, atMs: 1_795_000_002_000 });
    sub.handler({ type: "rejected", stream: sub.ref, reason: "subscription_limit" });
    expect(endedSymbols(emitted)).toEqual(["005930", "005930"]);
    expect(emitted.filter((event) => event.type === "watch_limited")).toEqual([]);
    expect(useRelayLimitsStore.getState().reasons).toEqual({});
  });

  test("체결 줄만 끊기면 그 종목의 줄이 끊겼다고 알리고 예상체결가를 끝내며, 늦게 온 앞선 체결은 버린다", () => {
    const hub = fakeFeed();
    const emitted: QuoteEvent[] = [];
    publicWatchRoute({ hub: hub.feed, direct: null }).watch(["005930"], "combined", (event) => emitted.push(event));
    const trade = hub.subs[0]!;
    const tradeFrame = (atMs: number, price: number): void => trade.handler({ type: "frame", stream: trade.ref, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "quote", data: sampleQuoteState({ atMs, price }) } } });
    tradeFrame(1_795_000_002_000, 71_500);
    tradeFrame(1_795_000_001_000, 71_000);
    expectedFrame(hub.expected[0]!, 1_795_000_003_000, 71_900);
    trade.handler({ type: "link", stream: trade.ref, live: false, atMs: 1_795_000_004_000, cause: "source_interrupted" });
    trade.handler({ type: "link", stream: trade.ref, live: true, atMs: 1_795_000_005_000 });

    expect(emitted.flatMap((event) => (event.type === "quotes" ? event.quotes.map((quote) => quote.price) : []))).toEqual([71_500]);
    expect(emitted.flatMap((event) => (event.type === "quote_link" ? [event.live] : []))).toEqual([false, true]);
    expect(endedSymbols(emitted)).toEqual(["005930"]);
  });

  test("직결 자리를 잃으면 허브의 예상체결가를 받고 자리를 되찾으면 직결의 값을 받는다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps }).watch(["005930"], "combined", (event) => emitted.push(event));
    expectedFrame(direct.expected[0]!, 1_795_000_001_000, 71_900);
    expect(liveExpected(hub)).toEqual([]);

    direct.setSeats([]);
    expectedFrame(hub.expected[0]!, 1_795_000_002_000, 72_000, 70_000);
    expect(liveExpected(direct)).toEqual([]);

    direct.clock.advance(UPGRADE_HYSTERESIS_MS);
    direct.setSeats(["005930"]);
    expectedFrame(direct.expected[1]!, 1_795_000_003_000, 72_100);
    expect(liveExpected(hub)).toEqual([]);

    expect(expectedEvents(emitted).map((event) => event.price)).toEqual([71_900, 72_000, 72_100]);
    expect(endedSymbols(emitted)).toEqual([]);
  });

  test("줄을 다시 열 때 허브나 직결이 이어 주면 예상체결가를 끝내지 않고, NXT거나 줄 곳이 없으면 끝낸다", () => {
    const endedBy = (route: ReturnType<typeof publicWatchRoute>, symbols: SymbolCode[], venue: Venue, tier: QuoteTier): SymbolCode[] => {
      const emitted: QuoteEvent[] = [];
      route.watch(symbols, venue, (event) => emitted.push(event), new Map(symbols.map((code) => [code, tier])));
      return endedSymbols(emitted);
    };
    const direct = fakeDirect(["005930"]);
    const served = publicWatchRoute({ hub: fakeFeed().feed, direct: direct.engine, deps: direct.clock.deps });
    expect(endedBy(served, ["005930"], "combined", "watch")).toEqual([]);
    expect(endedBy(served, ["005930"], "combined", "heatmap")).toEqual([]);
    expect(endedBy(served, [], "combined", "watch")).toEqual([]);
    expect(endedBy(served, ["005930"], "combined", "watch")).toEqual([]);
    expect(endedBy(served, ["005930"], "nxt", "watch")).toEqual(["005930"]);
    expect(endedBy(served, ["005930"], "krx", "watch")).toEqual([]);

    const alone = fakeDirect(["005930"]);
    const directOnly = publicWatchRoute({ hub: null, direct: alone.engine, deps: alone.clock.deps });
    expect(endedBy(directOnly, ["005930"], "combined", "watch")).toEqual([]);
    expect(endedBy(directOnly, ["005930"], "combined", "heatmap")).toEqual(["005930"]);
    alone.setSeats([]);
    expect(endedBy(directOnly, ["005930"], "combined", "watch")).toEqual(["005930"]);
  });

  test("예상체결가를 받아도 키움 실시간 자리 요청은 종목마다 한 번이다", () => {
    const direct = fakeDirect(["005930", "000660"]);
    const route = publicWatchRoute({ hub: null, direct: direct.engine, deps: direct.clock.deps });
    route.watch(["005930", "000660"], "combined", () => {});
    for (const sub of direct.expected) expectedFrame(sub, 1_795_000_001_000, 71_900);
    direct.flushWants();
    expect(direct.sentWants).toEqual([["005930", "000660"]]);
  });

  const indexRef: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
  const indexFrame = (levelCenti: number, kind: "snapshot" | "delta" = "snapshot"): HubEvent => ({
    type: "frame",
    stream: indexRef,
    frame: { kind, venue: "combined", symbol: 0, sequence: 1, body: { channel: "index", data: { atMs: 1_795_000_001_000, levelCenti, changeCenti: 1_000, cumulativeVolume: 250_000 } } },
  });
  const indexPrices = (events: readonly QuoteEvent[]) => events.flatMap((event) => (event.type === "quotes" ? event.quotes.map((quote) => quote.price) : []));
  const watchIndex = (hub: Pick<HubFeed, "subscribe"> | null, direct: ReturnType<typeof fakeDirect> | null) => {
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub, direct: direct?.engine ?? null, ...(direct === null ? {} : { deps: direct.clock.deps }) });
    route.watch(["IDX:001", "IDX:101", "IDX:201"], "krx", (event) => emitted.push(event));
    return { emitted, route };
  };

  test("국내 지수 3종은 직결 좌석이 있어도 직결 wants를 쓰지 않고 항상 허브로 구독한다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["IDX:001", "IDX:101", "IDX:201"]);
    const { emitted, route } = watchIndex(hub.feed, direct);
    direct.flushWants();
    expect(direct.sentWants).toEqual([]);
    expect(direct.engine.wants.list()).toEqual([]);
    expect(direct.subs).toEqual([]);
    expect(hub.subs.map((s) => s.ref)).toEqual([
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", venue: "combined", symbol: "IDX:101" },
      { channel: "index", venue: "combined", symbol: "IDX:201" },
    ]);

    hub.subs[0]!.handler(indexFrame(265_012));
    expect(emitted).toMatchObject([{ type: "quotes", venue: "krx", quotes: [{ symbol: "IDX:001", price: 2650.12 }] }]);

    route.stop();
    expect(hub.subs.every((s) => !s.live)).toBe(true);
  });

  test("허브가 끊겨도 지수는 직결로 옮기지 않고 허브 재연결로 값이 이어진다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect();
    const { emitted } = watchIndex(hub.feed, direct);
    hub.subs[0]!.handler(indexFrame(260_000));
    hub.subs[0]!.handler({ type: "link", stream: indexRef, live: false, atMs: 1_795_000_002_000 });
    direct.setSeats(["IDX:001"]);
    expect(direct.subs).toEqual([]);
    hub.subs[0]!.handler({ type: "subscribed", stream: indexRef });
    hub.subs[0]!.handler(indexFrame(261_000));
    hub.subs[0]!.handler(indexFrame(262_000, "delta"));
    expect(indexPrices(emitted)).toEqual([2600, 2610, 2620]);
    expect(limitedChanges(emitted)).toEqual([]);
  });

  test("키 없는 사용자의 지수는 허브로 받고 허브가 다시 이어지면 값이 이어진다", () => {
    const hub = fakeFeed();
    const { emitted } = watchIndex(hub.feed, null);
    expect(hub.subs.map((s) => s.ref)).toEqual([
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", venue: "combined", symbol: "IDX:101" },
      { channel: "index", venue: "combined", symbol: "IDX:201" },
    ]);
    hub.subs[0]!.handler(indexFrame(260_000));
    hub.subs[0]!.handler({ type: "link", stream: indexRef, live: false, atMs: 1_795_000_002_000 });
    hub.subs[0]!.handler({ type: "subscribed", stream: indexRef });
    hub.subs[0]!.handler(indexFrame(261_000));
    expect(hub.subs).toHaveLength(3);
    expect(indexPrices(emitted)).toEqual([2600, 2610]);
    expect(limitedChanges(emitted)).toEqual([]);
  });
});
