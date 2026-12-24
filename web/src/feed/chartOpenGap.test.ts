import { expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import { BarFeed, displayBars, type History } from "../chart/barFeed";
import { EngineFeed } from "./direct/engineFeed";
import { hubBarRoute } from "./hubRoutes";

const SYMBOL = "005930";
const OPENED_MINUTE = Date.parse("2026-12-15T13:05:00+09:00");
const MINUTE = 60_000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const barAt = (minute: number, price: number): Bar => ({ t: (OPENED_MINUTE + minute * MINUTE) / 1000, o: price, h: price, l: price, c: price, v: 10 });
const printAt = (atMs: number, price: number): TradePrint => ({ atMs, price, quantity: 10, side: "buy", venue: "krx" });
const pageOf = (bars: Bar[], current: Bar): BarsPage => ({ symbol: SYMBOL, venue: "combined", period: "1m", bars, current, nextBefore: null, seq: null });

test("직접 연결 차트를 연 뒤 첫 체결이 다음 분에 와도 열 때의 분봉이 남는다", async () => {
  let now = OPENED_MINUTE + 50_000;
  let latest = pageOf([barAt(-1, 100)], barAt(0, 101));
  let shown: History | null = null;
  const show = (history: History) => void (shown = history);
  const engine = new EngineFeed({ now: () => now });
  engine.setSeats(new Set([SYMBOL]), true);
  const route = hubBarRoute(engine, async () => null, () => now, async () => latest);
  const feed = new BarFeed(
    async () => latest,
    { reset: show, live: show, confirmed: show, prepended: show, failed: (error) => { throw error; }, olderFailed: () => {}, subError: () => {} },
    { subscribe: (key, handler) => route.subscribe(key, "s", handler) },
  );
  feed.open({ symbol: SYMBOL, venue: "combined", period: "1m" });
  await settle();

  now = OPENED_MINUTE + MINUTE + 10_000;
  latest = pageOf([barAt(-1, 100), barAt(0, 102)], barAt(1, 103));
  engine.receiveMarket([{ type: "trades", symbol: SYMBOL, venue: "combined", prints: [printAt(now, 103)] }]);
  await settle();

  expect(displayBars(shown!).map((bar) => [bar.t, bar.c])).toEqual([barAt(-1, 100), barAt(0, 102), barAt(1, 103)].map((bar) => [bar.t, bar.c]));
  feed.dispose();
});
