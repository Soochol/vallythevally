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
  isUsSpotOpen,
  tickerGroupNotes,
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
    expect(canRotateTicker(tickerGroupsInOrder(buildUsTickerItems([], false), []))).toBe(false);
    const us = buildUsTickerItems(ALL_GLOBAL, false);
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
    const items = buildUsTickerItems(ALL_GLOBAL, false);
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
    const us = buildUsTickerItems(ALL_GLOBAL, false);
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

const at = (iso: string): number => Date.parse(iso) / 1000;
const spotAt = (asOf: number): readonly GlobalIndexQuote[] => ALL_GLOBAL.map((item) => ({ ...item, asOf }));
const futuresAt = (asOf: number): readonly UsIndexFuturesQuote[] => ALL_FUTURES.map((item) => ({ ...item, asOf }));
const usNote = (asOf: string, now: string) => tickerGroupNotes(spotAt(at(asOf)), [], at(now)).us;
const futuresNote = (asOf: string, now: string) => tickerGroupNotes([], futuresAt(at(asOf)), at(now)).futures;
const closed = (date: string) => ({ lead: null, trail: `${date} 마감` });

describe("미국 현물 안내", () => {
  test.each([
    ["장중", "2026-12-23T11:00:00-05:00", "2026-12-23T11:00:00-05:00"],
    ["받은 지 30분", "2026-12-23T11:00:00-05:00", "2026-12-23T11:30:00-05:00"],
    ["서머타임 개장", "2026-07-01T13:30:00Z", "2026-07-01T13:30:00Z"],
  ])("열려 있으면 안내가 없다: %s", (_name, asOf, now) => {
    expect(usNote(asOf, now)).toBeNull();
  });

  test.each([
    ["받은 지 30분 넘음", "2026-12-23T11:00:00-05:00", "2026-12-23T11:31:00-05:00", "12월 23일"],
    ["16시 마감", "2026-12-23T16:00:00-05:00", "2026-12-23T16:00:00-05:00", "12월 23일"],
    ["13시 조기 폐장 뒤 15시", "2026-12-24T13:00:00-05:00", "2026-12-24T15:00:00-05:00", "12월 24일"],
    ["개장 직후 어제 값", "2026-12-23T16:00:00-05:00", "2026-12-24T09:30:00-05:00", "12월 23일"],
    ["주말의 새 값", "2026-12-26T11:00:00-05:00", "2026-12-26T11:00:00-05:00", "12월 26일"],
    ["겨울의 13시 30분 UTC는 개장 전", "2026-12-23T13:30:00Z", "2026-12-23T13:30:00Z", "12월 23일"],
    ["한국 날짜가 아닌 뉴욕 날짜", "2026-12-25T02:00:00+09:00", "2026-12-26T13:20:00+09:00", "12월 24일"],
  ])("닫혀 있으면 마감일을 적는다: %s", (_name, asOf, now, date) => {
    expect(usNote(asOf, now)).toEqual(closed(date));
  });

  test("원/달러의 새 시각은 현물을 열린 것으로 만들지 않는다", () => {
    const now = at("2026-12-24T11:00:00-05:00");
    const items = spotAt(at("2026-12-23T16:00:00-05:00")).map((item) => (item.id === "usd_krw" ? { ...item, asOf: now } : item));
    expect(isUsSpotOpen(items, now)).toBe(false);
    expect(tickerGroupNotes(items, [], now).us).toEqual(closed("12월 23일"));
  });

  test("13시에 닫는 날에는 폐장 뒤에 온 값이 있어도 마감으로 적는다", () => {
    expect(usNote("2026-12-24T13:41:06-05:00", "2026-12-24T14:05:00-05:00")).toEqual(closed("12월 24일"));
    expect(usNote("2026-11-27T13:41:00-05:00", "2026-11-27T13:50:00-05:00")).toEqual(closed("11월 27일"));
    expect(usNote("2028-07-03T13:20:00-04:00", "2028-07-03T13:30:00-04:00")).toEqual(closed("7월 3일"));
    expect(usNote("2026-12-24T12:58:00-05:00", "2026-12-24T12:59:00-05:00")).toBeNull();
    expect(usNote("2026-11-20T13:49:00-05:00", "2026-11-20T13:50:00-05:00")).toBeNull();
  });

  test("새벽에도 움직이는 VIX의 시각은 현물 마감일과 열림을 바꾸지 않는다", () => {
    const now = at("2026-12-28T04:00:00-05:00");
    const overnight = spotAt(at("2026-12-24T13:41:00-05:00")).map((item) => (item.id === "vix" ? { ...item, asOf: now - 900 } : item));
    expect(tickerGroupNotes(overnight, [], now).us).toEqual(closed("12월 24일"));

    const holidaySession = at("2027-01-18T10:00:00-05:00");
    const holiday = spotAt(at("2027-01-15T16:10:00-05:00")).map((item) => (item.id === "vix" ? { ...item, asOf: holidaySession - 900 } : item));
    expect(isUsSpotOpen(holiday, holidaySession)).toBe(false);
    expect(tickerGroupNotes(holiday, [], holidaySession).us).toEqual(closed("1월 15일"));
  });

  test("VIX에만 열려 있는 동안 지연 문구가 붙는다", () => {
    const delays = (spotOpen: boolean) => buildUsTickerItems(ALL_GLOBAL, spotOpen).flatMap((item) => (item.delayText === null ? [] : [[item.id, item.delayText]]));
    expect(delays(true)).toEqual([["vix", "15분 지연"]]);
    expect(delays(false)).toEqual([]);
  });
});

describe("미국 선물 안내", () => {
  const delayed = { lead: "미국 선물", trail: "10분 지연" };

  test("가장 새 값에서 2시간까지는 지연, 넘으면 마감일이다", () => {
    expect(futuresNote("2026-12-23T11:00:00-05:00", "2026-12-23T13:00:00-05:00")).toEqual(delayed);
    expect(futuresNote("2026-12-23T11:00:00-05:00", "2026-12-23T13:01:00-05:00")).toEqual({ lead: "미국 선물", trail: "12월 23일 마감" });
  });

  test("뉴욕 17~18시 정비 시간과 다시 열린 직후의 지연 값은 지연으로 남는다", () => {
    expect(futuresNote("2026-12-22T17:00:00-05:00", "2026-12-22T17:59:00-05:00")).toEqual(delayed);
    expect(futuresNote("2026-12-22T17:00:00-05:00", "2026-12-22T18:10:00-05:00")).toEqual(delayed);
  });

  test("값이 없는 묶음과 국내 묶음에는 안내가 없다", () => {
    expect(tickerGroupNotes([], [], at("2026-12-23T11:00:00-05:00"))).toEqual({ domestic: null, us: null, futures: null });
  });
});
