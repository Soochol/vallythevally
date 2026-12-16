import { describe, expect, test } from "vitest";
import { BarFeed, displayBars, type History } from "../../chart/barFeed";
import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { Period } from "../../api/generated/Period";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import { hubBarRoute, periodMinutes, periodStartMs } from "../hubRoutes";
import { EngineFeed } from "./engineFeed";
import { pastSeed, type PastBars } from "./pastBars";

const HOUR = 1_700_002_800;
const NOW = HOUR + 32 * 60 + 20;
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const flat = (t: number, price: number, v = 10): Bar => ({ t, o: price, h: price, l: price, c: price, v });
const print = (second: number, price: number): TradePrint => ({ atMs: second * 1000, price, quantity: 3, side: "buy", venue: "krx" });

const minuteBars = Array.from({ length: 500 }, (_, i) => flat(HOUR + 32 * 60 - (500 - i) * 60, 100));
const startOf = (period: Period, t: number): number => {
  const minutes = periodMinutes(period);
  return minutes === null ? periodStartMs("D", t * 1000) / 1000 : t - (t % (minutes * 60));
};

const server = (quietMinute: boolean): PastBars => (q) => {
  const raw = quietMinute ? minuteBars : [...minuteBars, flat(HOUR + 32 * 60, 100)];
  const start = startOf(q.period, NOW);
  const groups = new Map<number, Bar>();
  for (const bar of raw) {
    const t = startOf(q.period, bar.t);
    const held = groups.get(t);
    groups.set(t, held ? { ...held, v: held.v + bar.v } : { ...bar, t });
  }
  const bars = [...groups.values()].filter((bar) => bar.t < start).slice(-(q.limit ?? 500));
  return Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars, current: groups.get(start) ?? null, nextBefore: bars[0]?.t ?? null, seq: null, asOf: NOW } satisfies BarsPage);
};

async function chart(period: Period, quietMinute = false) {
  const past = server(quietMinute);
  const feed = new EngineFeed({ past, now: () => NOW * 1000 });
  feed.setSeats(new Set(["005930"]), true);
  const route = hubBarRoute(feed, pastSeed(past), () => NOW * 1000);
  let history: History | null = null;
  const keep = (next: History) => {
    history = next;
  };
  const bars = new BarFeed(past, { reset: keep, prepended: keep, failed: () => {}, olderFailed: () => {}, live: keep, confirmed: keep, subError: () => {} }, { subscribe: (key, handler) => route.subscribe(key, "s", handler) });
  bars.open({ symbol: "005930", venue: "combined", period });
  await flush();
  return {
    trade: async (second: number, price: number) => {
      feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(second, price)] }]);
      await flush();
    },
    last: () => displayBars(history!).at(-1)!,
  };
}

describe("직결 체결로 움직이는 차트의 마지막 봉", () => {
  for (const quietMinute of [false, true]) {
    test.each(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "D"] as const)(`%s 봉이 구간 도중에 열려도 현재가를 따라간다 (이번 분 체결 ${quietMinute ? "없음" : "있음"})`, async (period) => {
      const c = await chart(period, quietMinute);
      const before = c.last();
      await c.trade(NOW + 1, 130);
      expect(c.last()).toMatchObject({ c: 130, h: 130 });
      if (period !== "D" && c.last().t === before.t) expect(c.last()).toMatchObject({ o: before.o, v: before.v + 3 });
      await c.trade(NOW + 2, 90);
      expect(c.last()).toMatchObject({ c: 90, h: 130, l: 90 });
    });
  }
});
