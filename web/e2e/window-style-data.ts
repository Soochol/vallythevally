import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternMatchItem } from "../src/api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import type { PreMarketDaySeries } from "../src/api/generated/PreMarketDaySeries";
import type { Scenario } from "./harness";
import { BASE, snapshot } from "./order-window";

export const CHART_SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const kstSec = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
const symbolOf = (url: URL, index = 3): string => decodeURIComponent(url.pathname.split("/")[index] ?? "");

const entry = (code: string, name: string, qty: number, qtyChange = 0) => ({ code, name, qty, qtyChange });
const BROKER_SNAPSHOTS: readonly FeedBrokers[] = [
  { t: at("09:20:00"), sells: [entry("141", "삼성", 100), entry("042", "모간서울", 60)], buys: [entry("151", "키움", 100), entry("033", "JP모간", 60), entry("152", "미래", 40)] },
  { t: at("09:24:00"), sells: [entry("141", "삼성", 200), entry("042", "모간서울", 120)], buys: [entry("151", "키움", 200), entry("033", "JP모간", 120), entry("152", "미래", 40)] },
  { t: at("09:28:00"), sells: [entry("141", "삼성", 450), entry("042", "모간서울", 750)], buys: [entry("151", "키움", 850), entry("033", "JP모간", 150), entry("152", "미래", 240)] },
  { t: at("09:32:00"), sells: [entry("141", "삼성", 550), entry("042", "모간서울", 810), entry("143", "한투", 300)], buys: [entry("151", "키움", 950), entry("033", "JP모간", 210), entry("152", "미래", 240)] },
];

export function serveBrokers(scenario: Scenario): void {
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/brokers$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    const body: BrokerDay = { symbol: symbolOf(url), date: "20261109", source: "store", snapshots: [...BROKER_SNAPSHOTS], gaps: [], live: true, cursor: "", reset: true };
    return { body };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/brokers\/days$/.test(url.pathname), (request) => ({ body: { symbol: symbolOf(new URL(request.url())), days: ["20261109"] } }));
}

const TEN_DATES = ["20261116", "20261117", "20261118", "20261119", "20261120", "20261123", "20261124", "20261125", "20261126", "20261127"] as const;

function premarketSeries(): Record<string, PreMarketDaySeries> {
  const table: Record<string, PreMarketDaySeries> = {};
  TEN_DATES.forEach((date, idx) => {
    const isToday = idx === 9;
    const startPct = isToday ? 1.8 : Number(((idx - 4) * 0.25).toFixed(2));
    const midPct = isToday ? 4.6 : Number((startPct + 0.5).toFixed(2));
    const endPct = isToday ? 5.4 : Number((startPct + 0.7).toFixed(2));
    const startQty = isToday ? 28000 : 10000 + idx * 1000;
    const midQty = isToday ? 96000 : 24000 + idx * 3000;
    const endQty = isToday ? 168000 : 36000 + idx * 4000;
    const price = isToday ? 76200 : 71000 + idx * 200;
    const turnover = (qty: number, won: number) => Number(((qty * won) / 1_000_000).toFixed(1));
    table[date] = {
      date,
      source: "store",
      points: [
        { secOfDay: 31800, expectedPriceWon: price - 1500, expectedReturnPct: startPct, expectedQty: startQty, expectedTurnoverMillionWon: turnover(startQty, price - 1500) },
        { secOfDay: 32100, expectedPriceWon: price - 500, expectedReturnPct: midPct, expectedQty: midQty, expectedTurnoverMillionWon: turnover(midQty, price - 500) },
        { secOfDay: 32390, expectedPriceWon: price, expectedReturnPct: endPct, expectedQty: endQty, expectedTurnoverMillionWon: turnover(endQty, price) },
      ],
      lateDropPct: isToday ? 0.0 : 0.2,
      classification: isToday ? "genuineGap" : "flat",
      openPriceWon: price,
      return0900Pct: endPct,
      return0905Pct: endPct,
      return0910Pct: endPct,
    };
  });
  return table;
}

export function servePremarket(scenario: Scenario): void {
  const table = premarketSeries();
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/premarket\/days$/.test(url.pathname), (request) => {
    const symbol = symbolOf(new URL(request.url()));
    return { body: { symbol, days: symbol === "005930" ? [...TEN_DATES] : [] } };
  });
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/premarket\/compare$/.test(url.pathname), (request) => {
    const url = new URL(request.url());
    const wanted = (url.searchParams.get("days") ?? "").split(",").filter(Boolean);
    return { body: { symbol: symbolOf(url), series: wanted.map((day) => table[day]).filter((s): s is PreMarketDaySeries => s !== undefined) } };
  });
}

const SAMPLE_BARS: PatternBar[] = [
  { date: "2026-11-02", open: 59000, high: 59800, low: 58700, close: 59500, volume: 1200000, ma5: 59100, ma20: 57500, ma60: 55000, atr20: 1100, vma20: 1000000 },
  { date: "2026-11-03", open: 59500, high: 60400, low: 59300, close: 60200, volume: 1350000, ma5: 59400, ma20: 57700, ma60: 55200, atr20: 1100, vma20: 1020000 },
  { date: "2026-11-04", open: 60100, high: 61000, low: 59900, close: 60800, volume: 1400000, ma5: 59800, ma20: 58000, ma60: 55400, atr20: 1100, vma20: 1050000 },
  { date: "2026-11-05", open: 60800, high: 61500, low: 60500, close: 61200, volume: 1500000, ma5: 60200, ma20: 58300, ma60: 55600, atr20: 1100, vma20: 1080000 },
  { date: "2026-11-06", open: 61200, high: 61400, low: 60700, close: 60900, volume: 950000, ma5: 60500, ma20: 58600, ma60: 55800, atr20: 1100, vma20: 1090000 },
];
const FRAME = { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" } as const;
export const MATCHES: readonly PatternMatchItem[] = [
  { code: "000660", name: "SK하이닉스", start: "2024-07-22", end: "2024-07-26", score: 88.2, components: { body: 91, tail: 85, gap: 82, maPosition: null, volume: null }, dtwShift: 0, dirMismatches: 0, frame: FRAME, bars: SAMPLE_BARS, coreStartIndex: 0 },
  { code: "035420", name: "NAVER", start: "2026-08-18", end: "2026-08-24", score: 79.4, components: { body: 80, tail: 84, gap: 75, maPosition: null, volume: null }, dtwShift: 1, dirMismatches: 0, frame: FRAME, bars: SAMPLE_BARS, coreStartIndex: 0 },
  { code: "005380", name: "현대차", start: "2025-03-10", end: "2025-03-14", score: 71.0, components: { body: 70, tail: 72, gap: 70, maPosition: null, volume: null }, dtwShift: 0, dirMismatches: 1, frame: FRAME, bars: SAMPLE_BARS, coreStartIndex: 0 },
];

export function serveSimilar(scenario: Scenario, matches: readonly PatternMatchItem[] = MATCHES): void {
  const response: PatternSimilarResponse = {
    generation: 12,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 5,
      frame: FRAME,
      features: SAMPLE_BARS.map((_, i) => ({ body: 0.45 + i * 0.05, upperTail: 0.27, lowerTail: 0.27, gap: 0, volRatio: 0.2 + i * 0.05, ma5Dist: 0.36 + i * 0.1, ma20Dist: 1.8 + i * 0.2, dir: i === 4 ? "down" : "up" })),
      bars: SAMPLE_BARS,
      coreStartIndex: 0,
    },
    scanned: { total: 22224, passedFrame: 420, aboveMinScore: matches.length },
    matches: [...matches],
    elapsedMs: 4,
    cached: false,
  };
  scenario.on("/api/patterns/similar", () => ({ body: response }));
}

const INDEX_FIXTURES = { "IDX:001": { base: 2650, pcts: [0.0, 0.2, 0.42] }, "IDX:101": { base: 730, pcts: [0.0, 0.18, 0.41] }, "IDX:201": { base: 352, pcts: [0.0, 0.21, 0.43] } } as const;

export function serveIndexBars(scenario: Scenario): void {
  scenario.on((url) => url.pathname === "/api/bars" && (url.searchParams.get("symbol") ?? "") in INDEX_FIXTURES, (request) => {
    const url = new URL(request.url());
    const symbol = url.searchParams.get("symbol") as keyof typeof INDEX_FIXTURES;
    const spec = INDEX_FIXTURES[symbol];
    const period = url.searchParams.get("period") === "1m" ? "1m" : "D";
    const minuteBars: Bar[] = spec.pcts.map((pct, index) => {
      const minute = 9 * 60 + index * 30;
      const close = Number((spec.base * (1 + pct / 100)).toFixed(2));
      return { t: kstSec(`2026-11-09T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`), o: close, h: close, l: close, c: close, v: 1000 };
    });
    const dailyBars: Bar[] = [{ t: kstSec("2026-11-06T00:00:00"), o: spec.base, h: spec.base, l: spec.base, c: spec.base, v: 50000 }];
    const body: BarsPage = { symbol, venue: null, period, bars: period === "1m" ? minuteBars : dailyBars, current: null, nextBefore: null, seq: null };
    return { body };
  });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [] }));
}

export const TAPE_CODES = ["005930", "000660", "086520", "005935", "035420", "035720"] as const;

export function serveTapeBooks(scenario: Scenario): void {
  for (const code of TAPE_CODES) {
    scenario.reply(`/api/symbols/${code}/order-book`, { body: { ...snapshot(BASE), symbol: code } });
    scenario.reply(`/api/symbols/${code}/trades`, { body: { symbol: code, venue: "combined", trades: [] } });
    scenario.reply(`/api/symbols/${code}/fundamentals`, { body: { symbol: code, marketCap: null, per: null, pbr: null, eps: null, bps: null, shares: null } });
  }
}
