import { describe, expect, test } from "vitest";
import type { GlobalIndexQuote } from "../../api/generated/GlobalIndexQuote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UsIndexFuturesQuote } from "../../api/generated/UsIndexFuturesQuote";
import type { WatchQuote } from "../../stores/quoteBook";
import {
  buildDomesticTickerItems,
  buildFuturesTickerItems,
  buildUsTickerItems,
  canRotateTicker,
  fitTickerItems,
  formatTickerPrice,
  formatTickerRate,
  nextTickerGroup,
  tickerGroupNote,
  tickerGroupsInOrder,
  type TickerItemId,
} from "./indexTicker";

const watch = (symbol: SymbolCode, price: number, changeRate: number): WatchQuote => ({
  quote: { symbol, price, change: 0, changeRate, volume: 0, t: 1_795_000_000, source: "realtime", venue: null },
  limited: false,
  stale: false,
});

const ALL_GLOBAL: readonly GlobalIndexQuote[] = [
  { id: "usd_krw", price: 1385.5, change: 4.2, changeRate: 0.3, asOf: 1_795_000_000 },
  { id: "nasdaq", price: 19450.25, change: 215.4, changeRate: 1.12, asOf: 1_795_000_000 },
  { id: "sp500", price: 6012.8, change: -18.3, changeRate: -0.3, asOf: 1_795_000_000 },
  { id: "dow", price: 43800.0, change: 0, changeRate: 0, asOf: 1_795_000_000 },
  { id: "sox", price: 5120.4, change: 95.1, changeRate: 1.89, asOf: 1_795_000_000 },
  { id: "russell2000", price: 2340.15, change: -12.5, changeRate: -0.53, asOf: 1_795_000_000 },
  { id: "vix", price: 15.2, change: -0.8, changeRate: -5.0, asOf: 1_795_000_000 },
];

describe("indexTicker 포맷과 항목 생성", () => {
  test("가격은 천 단위 쉼표와 소수 둘째 자리를, 등락률은 부호와 톤을 만든다", () => {
    expect(formatTickerPrice(2650.1)).toBe("2,650.10");
    expect(formatTickerPrice(19450.256)).toBe("19,450.26");
    expect(formatTickerRate(1.2)).toEqual({ text: "+1.20%", tone: "up" });
    expect(formatTickerRate(-0.35)).toEqual({ text: "−0.35%", tone: "down" });
    expect(formatTickerRate(-0.001)).toEqual({ text: "0.00%", tone: "flat" });
    expect(formatTickerRate(0)).toEqual({ text: "0.00%", tone: "flat" });
  });

  test("국내 항목은 값이 없으면 대시를 보이고 원/달러는 없을 때 생략한다", () => {
    const quotes = new Map<SymbolCode, WatchQuote>([["IDX:001", watch("IDX:001", 2650.12, 0.85)]]);
    const withoutFx = buildDomesticTickerItems(quotes, []);
    expect(withoutFx.map((item) => [item.id, item.label, item.priceText, item.rateText, item.tone])).toEqual([
      ["kospi", "코스피", "2,650.12", "+0.85%", "up"],
      ["kosdaq", "코스닥", "—", null, "flat"],
      ["kospi200", "코스피200", "—", null, "flat"],
    ]);

    const withFx = buildDomesticTickerItems(quotes, ALL_GLOBAL);
    expect(withFx.map((item) => item.id)).toEqual(["kospi", "kosdaq", "kospi200", "usd_krw"]);
    expect(withFx[3]).toMatchObject({ id: "usd_krw", label: "원/달러", priceText: "1,385.50", rateText: "+0.30%", tone: "up" });
  });

  test("미국 항목은 정의된 순서대로 존재하는 항목만 담고 비어 있으면 순환하지 않는다", () => {
    expect(canRotateTicker(tickerGroupsInOrder(buildUsTickerItems([]), []))).toBe(false);
    const us = buildUsTickerItems(ALL_GLOBAL);
    expect(canRotateTicker(tickerGroupsInOrder(us, []))).toBe(true);
    expect(us.map((item) => item.id)).toEqual(["nasdaq", "sp500", "dow", "sox", "russell2000", "vix"]);
    expect(us.map((item) => item.label)).toEqual(["나스닥", "S&P500", "다우", "필라델피아 반도체", "러셀2000", "VIX"]);
  });
});

describe("fitTickerItems 숨김 우선순위", () => {
  test("국내 그룹은 원/달러 → 코스피200 순서로 숨기고 코스피·코스닥은 남긴다", () => {
    const items = buildDomesticTickerItems(new Map(), ALL_GLOBAL);
    const widths = new Map<TickerItemId, number>([
      ["kospi", 100],
      ["kosdaq", 100],
      ["kospi200", 100],
      ["usd_krw", 100],
    ]);
    const sep = 10;

    expect(fitTickerItems(items, widths, sep, 0).map((i) => i.id)).toEqual(["kospi", "kosdaq", "kospi200", "usd_krw"]);
    expect(fitTickerItems(items, widths, sep, 430).map((i) => i.id)).toEqual(["kospi", "kosdaq", "kospi200", "usd_krw"]);
    expect(fitTickerItems(items, widths, sep, 350).map((i) => i.id)).toEqual(["kospi", "kosdaq", "kospi200"]);
    expect(fitTickerItems(items, widths, sep, 250).map((i) => i.id)).toEqual(["kospi", "kosdaq"]);
    expect(fitTickerItems(items, widths, sep, 50).map((i) => i.id)).toEqual(["kospi", "kosdaq"]);
  });

  test("미국 그룹은 VIX → 러셀2000 → 다우 → 필라델피아 반도체 → S&P500 순으로 숨기며 표시 순서를 유지하고 나스닥은 남긴다", () => {
    const items = buildUsTickerItems(ALL_GLOBAL);
    const widths = new Map<TickerItemId, number>([
      ["nasdaq", 100],
      ["sp500", 100],
      ["dow", 100],
      ["sox", 100],
      ["russell2000", 100],
      ["vix", 100],
    ]);
    const sep = 10;

    expect(fitTickerItems(items, widths, sep, 650).map((i) => i.id)).toEqual(["nasdaq", "sp500", "dow", "sox", "russell2000", "vix"]);
    expect(fitTickerItems(items, widths, sep, 540).map((i) => i.id)).toEqual(["nasdaq", "sp500", "dow", "sox", "russell2000"]);
    expect(fitTickerItems(items, widths, sep, 430).map((i) => i.id)).toEqual(["nasdaq", "sp500", "dow", "sox"]);
    expect(fitTickerItems(items, widths, sep, 320).map((i) => i.id)).toEqual(["nasdaq", "sp500", "sox"]);
    expect(fitTickerItems(items, widths, sep, 210).map((i) => i.id)).toEqual(["nasdaq", "sp500"]);
    expect(fitTickerItems(items, widths, sep, 100).map((i) => i.id)).toEqual(["nasdaq"]);
    expect(fitTickerItems(items, widths, sep, 40).map((i) => i.id)).toEqual(["nasdaq"]);
  });
});

const ALL_FUTURES: readonly UsIndexFuturesQuote[] = [
  { id: "russell2000", price: 2705.2, change: -2.2, changeRate: -0.0813, asOf: 1_795_000_000 },
  { id: "nasdaq100", price: 28122, change: 3.75, changeRate: 0.0133, asOf: 1_795_000_000 },
  { id: "sp500", price: 7370.25, change: -1.75, changeRate: -0.0237, asOf: 1_795_000_000 },
  { id: "dow", price: 49972, change: -31, changeRate: -0.062, asOf: 1_795_000_000 },
];

describe("미국 지수선물 묶음", () => {
  test("선물은 나스닥100·S&P500·다우·러셀2000 순서로 담고 현물 지수와 다른 id를 쓴다", () => {
    const futures = buildFuturesTickerItems(ALL_FUTURES);
    expect(futures.map((item) => [item.id, item.label, item.priceText, item.rateText, item.tone])).toEqual([
      ["nasdaq100_futures", "나스닥100", "28,122.00", "+0.01%", "up"],
      ["sp500_futures", "S&P500", "7,370.25", "−0.02%", "down"],
      ["dow_futures", "다우", "49,972.00", "−0.06%", "down"],
      ["russell2000_futures", "러셀2000", "2,705.20", "−0.08%", "down"],
    ]);
    expect(buildFuturesTickerItems([])).toEqual([]);
  });

  test("묶음은 국내 → 미국 → 미국 선물 순서로 돌고 비어 있는 묶음은 건너뛴다", () => {
    const us = buildUsTickerItems(ALL_GLOBAL);
    const futures = buildFuturesTickerItems(ALL_FUTURES);
    const all = tickerGroupsInOrder(us, futures);
    expect(all).toEqual(["domestic", "us", "futures"]);
    expect(nextTickerGroup("domestic", all)).toBe("us");
    expect(nextTickerGroup("us", all)).toBe("futures");
    expect(nextTickerGroup("futures", all)).toBe("domestic");

    const futuresOnly = tickerGroupsInOrder([], futures);
    expect(futuresOnly).toEqual(["domestic", "futures"]);
    expect(canRotateTicker(futuresOnly)).toBe(true);
    expect(nextTickerGroup("domestic", futuresOnly)).toBe("futures");
    expect(nextTickerGroup("us", futuresOnly)).toBe("domestic");
  });

  test("선물 묶음에만 앞뒤 안내 글자가 붙는다", () => {
    expect(tickerGroupNote("futures")).toEqual({ lead: "미국 선물", trail: "10분 지연" });
    expect(tickerGroupNote("domestic")).toBeNull();
    expect(tickerGroupNote("us")).toBeNull();
  });

  test("폭이 모자라면 러셀2000 → 다우 → S&P500 순으로 숨기고 나스닥100은 남긴다", () => {
    const items = buildFuturesTickerItems(ALL_FUTURES);
    const widths = new Map<TickerItemId, number>([
      ["nasdaq100_futures", 100],
      ["sp500_futures", 100],
      ["dow_futures", 100],
      ["russell2000_futures", 100],
    ]);
    const sep = 10;

    expect(fitTickerItems(items, widths, sep, 430).map((i) => i.id)).toEqual(["nasdaq100_futures", "sp500_futures", "dow_futures", "russell2000_futures"]);
    expect(fitTickerItems(items, widths, sep, 320).map((i) => i.id)).toEqual(["nasdaq100_futures", "sp500_futures", "dow_futures"]);
    expect(fitTickerItems(items, widths, sep, 210).map((i) => i.id)).toEqual(["nasdaq100_futures", "sp500_futures"]);
    expect(fitTickerItems(items, widths, sep, 100).map((i) => i.id)).toEqual(["nasdaq100_futures"]);
    expect(fitTickerItems(items, widths, sep, 30).map((i) => i.id)).toEqual(["nasdaq100_futures"]);
  });
});
