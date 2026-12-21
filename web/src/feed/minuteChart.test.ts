import { describe, expect, test } from "vitest";
import type { BarsQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { Period } from "../api/generated/Period";
import { BarFeed, displayBars, type History } from "../chart/barFeed";
import { EngineFeed } from "./direct/engineFeed";
import { pastSeed, type PastBars, sharingSeeds } from "./direct/pastBars";
import { TradeMinutes } from "./direct/tradeMinutes";
import { minutePeriodMinutes } from "../lib/symbol";
import { hubBarRoute, periodStartMs } from "./hubRoutes";
import type { HubEvent, StreamRef } from "./protocol";

const HOUR = 1_700_002_800;
const MINUTE = HOUR + 32 * 60;
const NOW = MINUTE + 20;
const CODE = "005930";
const PERIODS = ["1m", "3m", "5m", "10m", "15m", "30m", "60m", "D"] as const;
type Via = "direct" | "hub";

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const flat = (t: number, price: number, v = 10): Bar => ({ t, o: price, h: price, l: price, c: price, v });
const closedMinutes = Array.from({ length: 500 }, (_, i) => flat(MINUTE - (500 - i) * 60, 100));
const startOf = (period: Period, t: number): number => {
  const minutes = minutePeriodMinutes(period);
  return minutes === null ? periodStartMs("D", t * 1000) / 1000 : t - (t % (minutes * 60));
};

function broker(quietMinute: boolean) {
  return (q: BarsQuery): BarsPage => {
    const start = startOf(q.period, NOW);
    const groups = new Map<number, Bar>();
    for (const bar of quietMinute ? closedMinutes : [...closedMinutes, flat(MINUTE, 100)]) {
      const t = startOf(q.period, bar.t);
      const held = groups.get(t);
      groups.set(t, held ? { ...held, v: held.v + bar.v } : { ...bar, t });
    }
    const bars = [...groups.values()].filter((bar) => bar.t < start).slice(-(q.limit ?? 500));
    return { symbol: q.symbol, venue: q.venue, period: q.period, bars, current: groups.get(start) ?? null, nextBefore: null, seq: null };
  };
}

async function chart(via: Via, period: Period, quietMinute = false) {
  let now = NOW * 1000;
  let down = false;
  const calls: number[] = [];
  const answer = broker(quietMinute);
  const fetch: PastBars = (q) => {
    calls.push(q.limit ?? 500);
    return down ? Promise.reject(new Error("down")) : Promise.resolve(answer(q));
  };
  const sharing = sharingSeeds(fetch, { now: () => now, setTimer: (run) => queueMicrotask(run), clearTimer: () => {} });
  const load: PastBars = (q, signal) => {
    const page = fetch(q, signal);
    sharing.note(q, page);
    return page;
  };
  const engine = new EngineFeed({ now: () => now });
  let emit: (event: HubEvent) => void = () => {};
  const ref: StreamRef = { channel: "bars", venue: "combined", symbol: CODE };
  let sequence = 0;
  const hubMinutes = new TradeMinutes((kind, data) => emit({ type: "frame", stream: ref, frame: { kind, venue: "combined", symbol: 0, sequence: ++sequence, body: { channel: "bars", data } } }));
  const hub = { subscribe: (_ref: StreamRef, handler: (event: HubEvent) => void) => ((emit = handler), () => {}) };
  engine.setSeats(new Set([CODE]), true);
  const route = hubBarRoute(via === "direct" ? engine : hub, pastSeed(sharing.past), () => now, sharing.past);
  let history: History | null = null;
  const keep = (next: History) => {
    history = next;
  };
  const feed = new BarFeed(load, { reset: keep, prepended: keep, failed: () => {}, olderFailed: () => {}, live: keep, confirmed: keep, subError: () => {} }, { subscribe: (key, handler) => route.subscribe(key, "s", handler) });
  feed.open({ symbol: CODE, venue: "combined", period });
  await flush();
  return {
    calls,
    wait: (ms: number) => (now += ms),
    breakDown: (value: boolean) => (down = value),
    trade: async (second: number, price: number, quantity = 3) => {
      now = Math.max(now, second * 1000);
      const prints = [{ atMs: second * 1000, price, quantity, side: "buy", venue: "krx" } as const];
      if (via === "direct") engine.receiveMarket([{ type: "trades", symbol: CODE, venue: "combined", prints }]);
      else hubMinutes.push(prints);
      await flush();
    },
    last: () => displayBars(history!).at(-1)!,
  };
}

describe.each(["direct", "hub"] as const)("%s 체결로 움직이는 차트의 마지막 봉", (via) => {
  for (const quietMinute of [false, true]) {
    test.each(PERIODS)(`%s 봉이 구간 도중에 열려도 추가 조회 없이 현재가를 따라간다 (이번 분 체결 ${quietMinute ? "없음" : "있음"})`, async (period) => {
      const c = await chart(via, period, quietMinute);
      const before = c.last();
      await c.trade(NOW + 1, 130);
      expect(c.last()).toMatchObject({ c: 130, h: 130 });
      await c.trade(NOW + 2, 90);
      expect(c.last()).toMatchObject({ c: 90, h: 130, l: 90 });
      if (c.last().t === before.t) expect(c.last()).toMatchObject({ o: before.o, v: before.v + 6 });
      expect(c.calls).toEqual([500]);
    });
  }

  test("구간이 넘어가면 앞 봉을 이어 온 값으로 확정하고 새 봉을 연다", async () => {
    const c = await chart(via, "3m");
    await c.trade(NOW + 1, 130);
    const bucket = startOf("3m", NOW);
    await c.trade(bucket + 181, 140);
    expect(c.last()).toEqual({ t: bucket + 180, o: 140, h: 140, l: 140, c: 140, v: 3 });
    expect(c.calls).toEqual([500]);
  });

  test("차트를 연 지 오래 지나 첫 체결이 오면 그 주기의 봉 하나만 다시 받는다", async () => {
    const c = await chart(via, "60m");
    c.wait(60_000);
    await c.trade(NOW + 60, 130);
    expect(c.last()).toMatchObject({ c: 130, h: 130 });
    expect(c.calls).toEqual([500, 1]);
  });

  test("받기에 실패하면 30초 뒤 체결에서 다시 받는다", async () => {
    const c = await chart(via, "60m");
    c.wait(60_000);
    c.breakDown(true);
    await c.trade(NOW + 60, 130);
    c.breakDown(false);
    await c.trade(NOW + 61, 131);
    expect(c.last().c).toBe(100);
    await c.trade(NOW + 91, 132);
    expect(c.last()).toMatchObject({ c: 132, h: 132 });
    expect(c.calls).toEqual([500, 1, 1]);
  });
});
