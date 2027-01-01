import { describe, expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { NewsItem } from "../../api/generated/NewsItem";
import { barTargetDate } from "../../chart/barJump";
import {
  computeDailyReturns,
  filterNewsByTitle,
  formatNewsDateLabel,
  formatNewsShortDate,
  formatNewsTime,
  formatReturnRate,
  groupNewsByDate,
  mergeNewsItems,
  returnTone,
  dayPointsOf,
  timeShare,
} from "./newsModel";

function makeItem(overrides: Partial<NewsItem> = {}): NewsItem {
  return {
    id: overrides.id ?? "20261218:0001:01:10",
    date: overrides.date ?? "2026-12-18",
    time: overrides.time ?? "09:30:00",
    seq: overrides.seq ?? "0001",
    pressCode: overrides.pressCode ?? "01",
    categoryCode: overrides.categoryCode ?? "10",
    pressName: overrides.pressName ?? "합성언론",
    title: overrides.title ?? "합성 제목",
    symbols: overrides.symbols ?? ["005930"],
    symbolName: overrides.symbolName ?? "가람전자",
  };
}

function kstSec(iso: string): number {
  return Math.floor(Date.parse(`${iso}+09:00`) / 1000);
}

describe("newsModel", () => {
  test("mergeNewsItems deduplicates by id keeping first and sorts descending", () => {
    const first = makeItem({ id: "a", date: "2026-12-18", time: "10:00:00", seq: "0002", title: "먼저" });
    const dup = makeItem({ id: "a", date: "2026-12-18", time: "10:00:00", seq: "0002", title: "나중" });
    const older = makeItem({ id: "b", date: "2026-12-17", time: "15:00:00", seq: "0009" });
    const sameTimeHigherSeq = makeItem({ id: "c", date: "2026-12-18", time: "10:00:00", seq: "0005" });

    const merged = mergeNewsItems([first, older], [dup, sameTimeHigherSeq]);
    expect(merged.map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(merged[1]!.title).toBe("먼저");
  });

  test("groupNewsByDate prepends empty pinnedDate when absent and no query is active", () => {
    const items = [makeItem({ id: "1", date: "2026-12-16" })];
    expect(groupNewsByDate(items, "2026-12-18", false)).toEqual([
      { date: "2026-12-18", items: [] },
      { date: "2026-12-16", items },
    ]);
    expect(groupNewsByDate(items, "2026-12-18", true)).toEqual([{ date: "2026-12-16", items }]);
    expect(groupNewsByDate(items, "2026-12-16", false)).toEqual([{ date: "2026-12-16", items }]);
  });

  test("filterNewsByTitle matches case-insensitively with trimmed query", () => {
    const items = [
      makeItem({ id: "1", title: "Alpha 합성 공시" }),
      makeItem({ id: "2", title: "Beta 합성 기사" }),
    ];
    expect(filterNewsByTitle(items, "  alpha ").map((item) => item.id)).toEqual(["1"]);
    expect(filterNewsByTitle(items, "   ").map((item) => item.id)).toEqual(["1", "2"]);
  });

  test("computeDailyReturns calculates percentage returns from daily bars", () => {
    const bars: Bar[] = [
      { t: kstSec("2026-12-16T09:00:00"), o: 100, h: 105, l: 98, c: 100, v: 1000 },
      { t: kstSec("2026-12-17T09:00:00"), o: 100, h: 103, l: 99, c: 102.35, v: 1200 },
      { t: kstSec("2026-12-18T09:00:00"), o: 102, h: 102, l: 100, c: 102.35, v: 900 },
    ];
    const returns = computeDailyReturns(bars);
    expect(returns.has("2026-12-16")).toBe(false);
    expect(returns.get("2026-12-17")).toBeCloseTo(2.35, 6);
    expect(returns.get("2026-12-18")).toBeCloseTo(0, 6);
  });

  test("formatting helpers produce expected labels and tones", () => {
    expect(formatNewsShortDate("2026-12-18")).toBe("12/18");
    expect(formatNewsDateLabel("2026-12-18")).toBe("12/18 (금)");
    expect(formatNewsTime("09:05:12")).toBe("09:05");
    expect(formatNewsTime("143022")).toBe("14:30");
    expect(formatReturnRate(2.35)).toBe("+2.35%");
    expect(formatReturnRate(-1.2)).toBe("−1.20%");
    expect(formatReturnRate(0.001)).toBe("0.00%");
    expect(returnTone(2.35)).toBe("up");
    expect(returnTone(-1.2)).toBe("down");
    expect(returnTone(0)).toBe("flat");
  });

  test("barTargetDate resolves period end date and clamps ongoing bars to today", () => {
    const today = "2026-12-18";
    expect(barTargetDate(kstSec("2026-12-15T10:15:00"), "5m", today)).toBe("2026-12-15");
    expect(barTargetDate(kstSec("2026-12-15T00:00:00"), "D", today)).toBe("2026-12-15");
    expect(barTargetDate(kstSec("2026-12-07T00:00:00"), "W", today)).toBe("2026-12-13");
    expect(barTargetDate(kstSec("2026-12-14T00:00:00"), "W", today)).toBe("2026-12-18");
    expect(barTargetDate(kstSec("2026-11-01T00:00:00"), "M", today)).toBe("2026-11-30");
    expect(barTargetDate(kstSec("2026-12-01T00:00:00"), "M", today)).toBe("2026-12-18");
    expect(barTargetDate(kstSec("2026-07-01T00:00:00"), "Q", today)).toBe("2026-09-30");
    expect(barTargetDate(kstSec("2026-10-01T00:00:00"), "Q", today)).toBe("2026-12-18");
    expect(barTargetDate(kstSec("2025-01-01T00:00:00"), "Y", today)).toBe("2025-12-31");
    expect(barTargetDate(kstSec("2026-01-01T00:00:00"), "Y", today)).toBe("2026-12-18");
  });

  test("dayPointsOf는 08시부터 20시까지를 전일 종가 대비 등락률로 바꾸고 timeShare는 그 밖의 시각을 끝에 붙인다", () => {
    const bar = (time: string, c: number) => ({ t: Date.parse(`2026-12-18T${time}:00+09:00`) / 1000, o: c, h: c, l: c, c, v: 1 });
    const points = dayPointsOf([bar("07:55", 90), bar("08:00", 100), bar("14:00", 110), bar("20:05", 120)], 100);
    expect(points.map(({ x }) => x)).toEqual([0, 0.5]);
    expect(points[1]!.rate).toBeCloseTo(10);
    expect([timeShare("07:10:00"), timeShare("14:00:00"), timeShare("22:40:00")]).toEqual([0, 0.5, 1]);
  });
});
