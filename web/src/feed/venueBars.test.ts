import { describe, expect, test } from "vitest";
import type { SeriesKey } from "../api/bars";
import type { BarsPage } from "../api/generated/BarsPage";
import { PUBLIC_DAY_BAR_POLL_MS, PUBLIC_MINUTE_BAR_POLL_MS, restBarRoute } from "../session/restFeeds";
import { hubBarRoute } from "./hubRoutes";
import type { SubEvent } from "./marketSocket";
import type { HubEvent, StreamRef } from "./protocol";
import { HUB_BARS_WAIT_MS, hubBarsOrPolling, UPGRADE_HYSTERESIS_MS } from "./router";

const START = Date.parse("2026-11-09T10:00:00+09:00");
const REF: StreamRef = { channel: "bars", venue: "krx", symbol: "005930" };
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function harness(period: SeriesKey["period"]) {
  let nowMs = START;
  let close = 100;
  let timers: { readonly atMs: number; readonly run: () => void }[] = [];
  const polls: number[] = [];
  const set = (run: () => void, delayMs: number) => {
    const timer = { atMs: nowMs + delayMs, run };
    timers.push(timer);
    return timer;
  };
  const clear = (handle: unknown) => {
    timers = timers.filter((timer) => timer !== handle);
  };
  const startSec = period === "D" ? Date.parse("2026-11-09T00:00:00+09:00") / 1000 : START / 1000;
  const page = (): BarsPage => ({ symbol: "005930", venue: "krx", period, bars: [], current: { t: startSec, o: 100, h: 500, l: 50, c: ++close, v: 10 }, nextBefore: null, seq: null });
  const rest = restBarRoute({
    set,
    clear,
    hidden: () => false,
    nowMs: () => nowMs,
    random: () => 0.5,
    getJson: async <T,>() => {
      polls.push(nowMs);
      return page() as T;
    },
  });
  const handlers = new Set<(event: HubEvent) => void>();
  const hub = {
    subscribe: (_ref: StreamRef, handler: (event: HubEvent) => void) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
  const events: SubEvent[] = [];
  const bars = hubBarRoute(hub, async () => page().current, () => nowMs, async () => page());
  const stop = hubBarsOrPolling(hub, bars, rest, { now: () => nowMs, setTimer: set, clearTimer: clear }).subscribe({ symbol: "005930", venue: "krx", period }, "c1", (event) => events.push(event));
  const emit = (event: HubEvent) => {
    for (const handler of [...handlers]) handler(event);
  };
  const advance = async (ms: number) => {
    await settle();
    const untilMs = nowMs + ms;
    for (;;) {
      const next = timers.filter((timer) => timer.atMs <= untilMs).sort((a, b) => a.atMs - b.atMs)[0];
      if (next === undefined) break;
      clear(next);
      nowMs = Math.max(nowMs, next.atMs);
      next.run();
      await settle();
    }
    nowMs = untilMs;
  };
  let sequence = 0;
  return {
    events,
    polls,
    stop,
    advance,
    timerCount: () => timers.length,
    listening: () => handlers.size,
    subscribed: () => emit({ type: "subscribed", stream: REF }),
    rejected: () => emit({ type: "rejected", stream: REF, reason: "not_collected" }),
    down: () => emit({ type: "link", stream: REF, live: false, atMs: nowMs }),
    trade: (price: number) => {
      const startMs = nowMs - (nowMs % 60_000);
      sequence += 1;
      emit({ type: "frame", stream: REF, frame: { kind: sequence === 1 ? "snapshot" : "delta", venue: "krx", symbol: 0, sequence, body: { channel: "bars", data: { coveredFromMs: START - 1, bars: [{ startMs, open: price, high: price, low: price, close: price, volume: 1 }] } } } });
    },
    closes: () => events.flatMap((event) => (event.type === "bar" ? [event.bar.c] : [])),
  };
}

describe("거래소별 차트 봉의 허브와 주기 조회", () => {
  test.each(["1m", "60m", "D"] as const)("%s: 허브가 봉을 주는 10분 동안 주기 조회가 없다", async (period) => {
    const h = harness(period);
    h.subscribed();
    for (let second = 0; second < 600; second += 1) {
      await h.advance(1_000);
      h.trade(1_000 + second);
      await settle();
    }
    expect(h.polls).toEqual([]);
    expect(h.closes().at(-1)).toBe(1_599);
  });

  test.each([
    ["1m", "거절하면", PUBLIC_MINUTE_BAR_POLL_MS],
    ["D", "거절하면", PUBLIC_DAY_BAR_POLL_MS],
    ["1m", "끊기면", PUBLIC_MINUTE_BAR_POLL_MS],
    ["D", "끊기면", PUBLIC_DAY_BAR_POLL_MS],
  ] as const)("%s: 허브가 %s 원래 주기의 조회로 봉이 계속 바뀐다", async (period, how, everyMs) => {
    const h = harness(period);
    if (how === "거절하면") h.rejected();
    else {
      h.subscribed();
      await h.advance(1_000);
      h.down();
    }
    await h.advance(3 * everyMs);
    expect(h.polls.slice(1).map((at, index) => at - h.polls[index]!)).toEqual([everyMs, everyMs, everyMs]);
    expect(h.closes().at(-1)).toBeGreaterThan(h.closes()[0]!);
    expect(h.events.map((event) => event.type)).not.toContain("sub_error");
  });

  test("허브가 답하지 않으면 5초 뒤부터 조회한다", async () => {
    const h = harness("1m");
    await h.advance(HUB_BARS_WAIT_MS - 1);
    expect(h.polls).toEqual([]);
    await h.advance(1);
    expect(h.polls).toHaveLength(1);
  });

  test("허브가 다시 이어지면 조회를 멈추고 허브 봉으로 돌아간다", async () => {
    const h = harness("1m");
    h.rejected();
    await h.advance(UPGRADE_HYSTERESIS_MS);
    h.subscribed();
    await h.advance(UPGRADE_HYSTERESIS_MS);
    h.trade(1_234);
    await settle();
    const polled = h.polls.length;
    await h.advance(60_000);
    expect(h.polls).toHaveLength(polled);
    expect(h.closes().at(-1)).toBe(1_234);
  });

  test("닫으면 허브 구독과 조회가 모두 멈춘다", async () => {
    const h = harness("1m");
    h.rejected();
    await h.advance(1_000);
    h.stop();
    expect(h.listening()).toBe(0);
    expect(h.timerCount()).toBe(0);
  });
});
