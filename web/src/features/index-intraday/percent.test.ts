import { expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { Quote } from "../../api/generated/Quote";
import { kstDay } from "../../lib/kst";
import { accumulateLiveQuote, buildFiveDaySeries, buildIntradaySeries, closesByDay, DAY_SLOT_MINUTES, formatSignedPct, inSession, kstMinuteOfDay, latestDays, observationDay, pickBaseClose, pointAtOrBefore } from "./percent";

const kstSec = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

const bar = (iso: string, c: number, o = c): Bar => ({ t: kstSec(iso), o, h: c, l: c, c, v: 100 });

const page = (bars: Bar[], current: Bar | null = null): BarsPage => ({
  symbol: "IDX:001",
  venue: null,
  period: "1m",
  bars,
  current,
  nextBefore: null,
  seq: null,
});

test("기준값은 실시간 시세가 있으면 price - change를 우선하고 없으면 직전 일봉 종가를 쓴다", () => {
  const day = kstDay(kstSec("2026-12-04T09:00:00"));
  const daily = [bar("2026-12-02T00:00:00", 2600), bar("2026-12-03T00:00:00", 2650), bar("2026-12-04T00:00:00", 2660)];
  expect(pickBaseClose(daily, day, null)).toBe(2650);

  const liveQuote: Quote = {
    symbol: "IDX:001",
    price: 2676.5,
    change: 24.5,
    changeRate: 0.92,
    volume: 1000,
    t: kstSec("2026-12-04T10:15:00"),
    source: "realtime",
    venue: null,
  };
  expect(pickBaseClose(daily, day, liveQuote)).toBe(2652);
});

test("실시간 시세가 같은 분이면 마지막 점을 덮고 다음 분이면 새 점을 추가한다", () => {
  const minutePage = page([
    bar("2026-12-04T09:00:00", 2650),
    bar("2026-12-04T09:01:00", 2663.25),
  ]);
  const dailyPage = page([bar("2026-12-03T00:00:00", 2650)]);

  const sameMinQuote: Quote = {
    symbol: "IDX:001",
    price: 2676.5,
    change: 26.5,
    changeRate: 1,
    volume: 1200,
    t: kstSec("2026-12-04T09:01:40"),
    source: "realtime",
    venue: null,
  };
  const updated = buildIntradaySeries(minutePage, dailyPage, sameMinQuote)!;
  expect(updated.points).toHaveLength(2);
  expect(updated.lastPct).toBeCloseTo(1, 5);

  const nextMinQuote: Quote = {
    ...sameMinQuote,
    price: 2689.75,
    change: 39.75,
    t: kstSec("2026-12-04T09:02:05"),
  };
  const appended = buildIntradaySeries(minutePage, dailyPage, nextMinQuote)!;
  expect(appended.points).toHaveLength(3);
  expect(appended.points.at(-1)!.minute).toBe(9 * 60 + 2);
  expect(appended.lastPct).toBeCloseTo(1.5, 5);
});

test("여러 분에 걸친 실시간 시세를 누적하면 중간 분 포인트가 보존되고 같은 분은 최신가로 갱신된다", () => {
  const minutePage = page([
    bar("2026-12-04T09:00:00", 2650),
    bar("2026-12-04T10:00:00", 2660),
  ]);
  const dailyPage = page([bar("2026-12-03T00:00:00", 2650)]);
  const quoteAt = (iso: string, price: number): Quote => ({
    symbol: "IDX:001",
    price,
    change: price - 2650,
    changeRate: ((price - 2650) / 2650) * 100,
    volume: 1000,
    t: kstSec(iso),
    source: "realtime",
    venue: null,
  });

  let live = accumulateLiveQuote(undefined, quoteAt("2026-12-04T10:01:05", 2665));
  live = accumulateLiveQuote(live, quoteAt("2026-12-04T10:01:45", 2670));
  live = accumulateLiveQuote(live, quoteAt("2026-12-04T10:02:10", 2685));
  live = accumulateLiveQuote(live, quoteAt("2026-12-04T10:03:30", 2658));
  live = accumulateLiveQuote(live, quoteAt("2026-12-04T11:30:00", 2675));

  const series = buildIntradaySeries(minutePage, dailyPage, live)!;
  expect(series.points.map((pt) => [pt.minute, pt.close])).toEqual([
    [9 * 60, 2650],
    [10 * 60, 2660],
    [10 * 60 + 1, 2670],
    [10 * 60 + 2, 2685],
    [10 * 60 + 3, 2658],
    [11 * 60 + 30, 2675],
  ]);
});

test("관측일 경계는 한국 시각 07:45를 기준으로 날이 바뀐다", () => {
  expect(observationDay(Date.parse("2026-12-04T07:44:59+09:00"))).toBe(kstDay(kstSec("2026-12-03T12:00:00")));
  expect(observationDay(Date.parse("2026-12-04T07:45:00+09:00"))).toBe(kstDay(kstSec("2026-12-04T12:00:00")));
});

test("시각·부호 서식과 최근 점 조회가 정확하다", () => {
  expect(kstMinuteOfDay(kstSec("2026-12-04T08:45:00"))).toBe(525);
  expect(formatSignedPct(0.421)).toBe("+0.42%");
  expect(formatSignedPct(-1.2)).toBe("-1.20%");
  expect(formatSignedPct(-0.0001)).toBe("0.00%");

  const pts = [
    { minute: 540, close: 100, change: 0, pct: 0 },
    { minute: 545, close: 101, change: 1, pct: 1 },
  ];
  expect(pointAtOrBefore(pts, 543)?.minute).toBe(540);
  expect(pointAtOrBefore(pts, 545)?.minute).toBe(545);
});

test("5일은 다섯 거래일만 남기고 그 앞날 종가를 기준으로 날마다 한 칸씩 잇는다", () => {
  const days = ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
  const closes = closesByDay(page(days.map((day, index) => bar(`${day}T09:00:00`, 1000 + index * 10))), null);
  const shown = latestDays([closes]);
  expect(shown).toEqual(days.slice(1).map((day) => kstDay(kstSec(`${day}T09:00:00`))));

  const series = buildFiveDaySeries(closes, page(days.map((day) => bar(`${day}T00:00:00`, 1000))), shown)!;
  expect(series.base).toBe(1000);
  expect(series.points.map(({ minute, close }) => [minute, close])).toEqual([1010, 1020, 1030, 1040, 1050].map((close, index) => [index * DAY_SLOT_MINUTES + 4, close]));
  expect(series.lastPct).toBeCloseTo(5);
});

test("5일의 마지막 날은 끝나지 않은 봉 대신 실시간 값을 쓰고 그 앞 봉은 남긴다", () => {
  const quote = (iso: string, price: number): Quote => ({ symbol: "IDX:001", price, change: 0, changeRate: 0, volume: 1, t: kstSec(iso), source: "realtime", venue: null });
  const live = accumulateLiveQuote(accumulateLiveQuote(undefined, quote("2026-12-04T09:01:00", 1001)), quote("2026-12-04T09:11:00", 1011))!;
  const closes = closesByDay(page([bar("2026-12-04T09:00:00", 1000), bar("2026-12-04T09:05:00", 1005), bar("2026-12-04T09:10:00", 1010)]), live);
  expect([...closes.get(live.day)!]).toEqual([[4, 1000], [9, 1005], [11, 1011]]);
});

test("정규장 시각은 09:00부터 15:30까지다", () => {
  expect(["08:59:59", "09:00:00", "15:30:59", "15:31:00"].map((time) => inSession(kstSec(`2026-12-04T${time}`)))).toEqual([false, true, true, false]);
});
