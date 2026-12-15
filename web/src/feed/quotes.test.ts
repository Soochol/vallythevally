import { beforeEach, describe, expect, test } from "vitest";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { SymbolCode } from "../api/generated/SymbolCode";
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
  const feed: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void, options?: SubscribeOptions) => {
      const sub = { ref, handler, options, live: true };
      subs.push(sub);
      return () => {
        sub.live = false;
      };
    },
  };
  return { feed, subs };
}

function fakeDirect(initialSeats: readonly SymbolCode[] = []) {
  const clock = new FakeClock();
  const { feed, subs } = fakeFeed();
  let seats = new Set<string>(initialSeats);
  const listeners = new Set<() => void>();
  const sentWants: (readonly string[])[] = [];
  let timer: (() => void) | null = null;
  const wants = new SeatWants(
    (symbols) => sentWants.push(symbols),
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
  return { clock, engine, subs, listeners, sentWants, setSeats, flushWants };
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
    });
  });

  test("기준가가 0 이하이면 무시하고 거래대금이 0이면 tradedMillionWon을 비워 둔다", () => {
    expect(stockQuote("005930", sampleQuoteState({ previousClose: 0 }))).toBeNull();
    expect(stockQuote("005930", sampleQuoteState({ previousClose: -100 }))).toBeNull();
    const quote = stockQuote("005930", sampleQuoteState({ tradedWon: 0 }));
    expect(quote).not.toBeNull();
    expect("tradedMillionWon" in quote!).toBe(false);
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
        quotes: [{ symbol: "005930", price: 71_500, change: 1_500, changeRate: (1_500 / 70_000) * 100, volume: 1_234_567, t: 1_795_000_002, source: "realtime", venue: "combined" }],
      },
      {
        type: "quotes",
        venue: "krx",
        quotes: [{ symbol: "005930", price: 71_300, change: 1_300, changeRate: (1_300 / 70_000) * 100, volume: 0, t: 1_795_000_002, source: "realtime", venue: "krx" }],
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
    expect(direct.listeners.size).toBe(1);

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

  test("직결 자리를 넘친 종목을 허브도 거절하면 watch_limited에 넣고, 직결 자리가 나면 해제한다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect(["005930"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["005930", "000660"], "combined", (event) => emitted.push(event));
    expect(direct.subs.map((s) => s.ref.symbol)).toEqual(["005930"]);
    expect(hub.subs.map((s) => s.ref.symbol)).toEqual(["000660"]);

    hub.subs[0]!.handler({ type: "rejected", stream: hub.subs[0]!.ref, reason: "not_collected" });
    expect(emitted).toEqual([{ type: "watch_limited", symbols: ["000660"] }]);

    direct.setSeats(["005930", "000660"]);
    expect(direct.subs.map((s) => s.ref.symbol)).toEqual(["005930", "000660"]);
    direct.subs[1]!.handler({ type: "subscribed", stream: direct.subs[1]!.ref });
    expect(hub.subs[0]!.live).toBe(false);
    expect(emitted).toEqual([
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
    expect(emitted).toEqual([{ type: "watch_limited", symbols: ["005930", "IDX:001"] }]);

    route.watch([], "combined", (event) => emitted.push(event));
    expect(emitted).toEqual([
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
    expect(direct.listeners.size).toBe(1);

    route.watch(["005930"], "krx", (event) => emitted.push(event));
    direct.flushWants();
    expect(direct.engine.wants.list()).toEqual(["005930"]);
    expect(direct.sentWants).toEqual([["005930"]]);
    expect(direct.listeners.size).toBe(1);
    expect(direct.subs[0]!.live).toBe(false);
    expect(direct.subs[1]!.ref).toEqual({ channel: "quote", venue: "krx", symbol: "005930" });
    expect(direct.subs[1]!.live).toBe(true);
    expect(emitted).toEqual([]);
  });

  test("키 사용자가 창 10개·관심 150개·조건검색 50개를 열면 SeatWants는 창→관심→조건검색 순이고, 좌석 198개 밖 조건검색 12개만 watch_limited가 된다", () => {
    const sym = (n: number) => String(n).padStart(6, "0");
    const windowSymbols = Array.from({ length: 10 }, (_, i) => sym(i));
    const watchSymbols = Array.from({ length: 150 }, (_, i) => sym(100 + i));
    const screenerSymbols = Array.from({ length: 50 }, (_, i) => sym(300 + i));
    const seated = [...windowSymbols, ...watchSymbols, ...screenerSymbols.slice(0, SEATS_PER_KEY - 160)];
    const direct = fakeDirect(seated);
    for (const symbol of windowSymbols) direct.engine.wants.add(symbol, WANT_PRIORITY.book);

    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: null, direct: direct.engine, deps: direct.clock.deps });
    const tiers = new Map<SymbolCode, QuoteTier>([
      ...watchSymbols.map((code) => [code, "watch"] as const),
      ...screenerSymbols.map((code) => [code, "screener"] as const),
    ]);
    route.watch([...watchSymbols, ...screenerSymbols], "combined", (event) => emitted.push(event), tiers);
    direct.flushWants();

    expect(direct.sentWants).toEqual([[...windowSymbols, ...watchSymbols, ...screenerSymbols]]);
    expect(emitted).toEqual([{ type: "watch_limited", symbols: screenerSymbols.slice(38).sort() }]);
  });

  test("키 사용자의 히트맵 250종목은 직결 wants·직결 feed에 절대 들어가지 않고 허브에만 tier heatmap으로 최대 200종목 구독된다", async () => {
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
    const subscribed = h.sent().filter((m) => m.type === "subscribe");
    expect(subscribed).toHaveLength(ACCOUNT_SYMBOL_QUOTA);
    const limited = emitted.filter((e) => e.type === "watch_limited").at(-1);
    expect(limited).toEqual({ type: "watch_limited", symbols: heatmapSymbols.slice(ACCOUNT_SYMBOL_QUOTA).sort() });
  });

  test("키 없는 사용자가 창·관심·조건검색·히트맵 200초과를 열면 실제 FeedHub가 히트맵부터 잘라 200종목 이하만 구독한다", async () => {
    const sym = (n: number) => String(n).padStart(6, "0");
    const windowSymbols = Array.from({ length: 10 }, (_, i) => sym(i));
    const watchSymbols = Array.from({ length: 120 }, (_, i) => sym(100 + i));
    const screenerSymbols = Array.from({ length: 50 }, (_, i) => sym(300 + i));
    const heatmapSymbols = Array.from({ length: 60 }, (_, i) => sym(500 + i));

    const h = createConnectedFeedHarness();
    for (const symbol of windowSymbols) h.feed.subscribe({ channel: "book", venue: "combined", symbol }, () => {});
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: h.feed, direct: null });
    const tiers = new Map<SymbolCode, QuoteTier>([
      ...watchSymbols.map((code) => [code, "watch"] as const),
      ...screenerSymbols.map((code) => [code, "screener"] as const),
      ...heatmapSymbols.map((code) => [code, "heatmap"] as const),
    ]);
    route.watch([...watchSymbols, ...screenerSymbols, ...heatmapSymbols], "combined", (event) => emitted.push(event), tiers);
    await h.flush();
    h.open();

    const subscribedSymbols = new Set(h.sent().filter((m) => m.type === "subscribe").map((m) => m.symbol));
    expect(subscribedSymbols.size).toBe(ACCOUNT_SYMBOL_QUOTA);
    for (const symbol of [...windowSymbols, ...watchSymbols, ...screenerSymbols]) expect(subscribedSymbols.has(symbol)).toBe(true);
    const limited = emitted.filter((e) => e.type === "watch_limited").at(-1);
    expect(limited?.type === "watch_limited" ? limited.symbols : []).toHaveLength(40);
    expect(limited?.type === "watch_limited" ? limited.symbols.every((s) => heatmapSymbols.includes(s)) : false).toBe(true);
  });

  test("종목 tier가 screener에서 watch로 올라가면 직결 SeatWants 우선순위와 허브 tier가 함께 승격된다", () => {
    const hub = fakeFeed();
    const direct = fakeDirect([]);
    const route = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["000001", "000002"], "combined", () => {}, new Map<SymbolCode, QuoteTier>([["000001", "screener"], ["000002", "watch"]]));
    expect(direct.engine.wants.list()).toEqual(["000002", "000001"]);
    expect(hub.subs.map((s) => [s.ref.symbol, s.options?.tier, s.live])).toEqual([
      ["000001", "screener", true],
      ["000002", "watch", true],
    ]);

    route.watch(["000001", "000002"], "combined", () => {}, new Map<SymbolCode, QuoteTier>([["000001", "watch"], ["000002", "screener"]]));
    expect(direct.engine.wants.list()).toEqual(["000001", "000002"]);
    expect(hub.subs.filter((s) => s.live).map((s) => [s.ref.symbol, s.options?.tier])).toEqual([
      ["000001", "watch"],
      ["000002", "screener"],
    ]);
  });

  test("허브에 hold된 종목이 heatmap에서 screener로 바뀌어도 여전히 hold 상태면 watch_limited를 유지한다", async () => {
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
      [extraSymbol, "screener"],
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
      quotes: [{ symbol: "005930", price: 71_400, change: 1_400, changeRate: (1_400 / 70_000) * 100, volume: 0, t: 1_795_000_001, source: "realtime", venue: "krx" }],
    });

    route.watch(["005930"], "nxt", (event) => emitted.push(event));
    expect(direct.subs[0]!.live).toBe(false);
    expect(direct.subs[1]!.ref).toEqual({ channel: "quote", venue: "nxt", symbol: "005930" });
    expect(direct.subs[1]!.live).toBe(true);
    expect(emitted.filter((e) => e.type === "watch_limited")).toEqual([]);
  });

  test("허브가 없거나 지수 구독을 거절하면 직결 index로 폴백해 실시간 갱신하고 watch_limited를 남기지 않는다", () => {
    const directOnly = fakeDirect(["IDX:001", "IDX:101"]);
    const directOnlyEmitted: QuoteEvent[] = [];
    const directOnlyRoute = publicWatchRoute({ hub: null, direct: directOnly.engine, deps: directOnly.clock.deps });

    directOnlyRoute.watch(["IDX:001", "IDX:101"], "combined", (event) => directOnlyEmitted.push(event));
    expect(directOnly.subs.map((s) => s.ref)).toEqual([
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", venue: "combined", symbol: "IDX:101" },
    ]);
    expect(directOnlyEmitted.filter((e) => e.type === "watch_limited")).toEqual([]);
    directOnly.subs[0]!.handler({
      type: "frame",
      stream: directOnly.subs[0]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "index", data: { atMs: 1_795_000_001_000, levelCenti: 265_012, changeCenti: 1_230, cumulativeVolume: 250_000 } } },
    });
    expect(directOnlyEmitted.at(-1)).toMatchObject({ type: "quotes", venue: "combined", quotes: [{ symbol: "IDX:001", price: 2650.12 }] });

    const hub = fakeFeed();
    const direct = fakeDirect(["IDX:001"]);
    const fallbackEmitted: QuoteEvent[] = [];
    const fallbackRoute = publicWatchRoute({ hub: hub.feed, direct: direct.engine, deps: direct.clock.deps });

    fallbackRoute.watch(["IDX:001"], "krx", (event) => fallbackEmitted.push(event));
    expect(hub.subs.map((s) => s.ref)).toEqual([{ channel: "index", venue: "combined", symbol: "IDX:001" }]);
    expect(direct.subs).toHaveLength(0);

    hub.subs[0]!.handler({ type: "rejected", stream: hub.subs[0]!.ref, reason: "subscription_limit" });
    expect(hub.subs[0]!.live).toBe(false);
    expect(direct.subs.map((s) => s.ref)).toEqual([{ channel: "index", venue: "combined", symbol: "IDX:001" }]);
    expect(fallbackEmitted.filter((e) => e.type === "watch_limited")).toEqual([]);
    direct.subs[0]!.handler({
      type: "frame",
      stream: direct.subs[0]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "index", data: { atMs: 1_795_000_002_000, levelCenti: 266_000, changeCenti: 2_218, cumulativeVolume: 260_000 } } },
    });
    expect(fallbackEmitted.at(-1)).toMatchObject({ type: "quotes", venue: "krx", quotes: [{ symbol: "IDX:001", price: 2660 }] });
  });

  test("허브가 subscribe 중 동기 거절해도 직결 index 구독 핸들을 덮어쓰지 않고 정리 시 직결까지 닫는다", () => {
    let hubStopped = false;
    const syncRejectHub: Pick<HubFeed, "subscribe"> = {
      subscribe: (ref, handler) => {
        handler({ type: "rejected", stream: ref, reason: "subscription_limit" });
        return () => {
          hubStopped = true;
        };
      },
    };
    const direct = fakeDirect(["IDX:001"]);
    const emitted: QuoteEvent[] = [];
    const route = publicWatchRoute({ hub: syncRejectHub, direct: direct.engine, deps: direct.clock.deps });

    route.watch(["IDX:001"], "nxt", (event) => emitted.push(event));
    expect(hubStopped).toBe(true);
    expect(direct.subs.map((s) => s.ref)).toEqual([{ channel: "index", venue: "combined", symbol: "IDX:001" }]);
    expect(direct.subs[0]!.live).toBe(true);
    expect(emitted.filter((e) => e.type === "watch_limited")).toEqual([]);

    route.stop();
    expect(direct.subs[0]!.live).toBe(false);
  });
});
