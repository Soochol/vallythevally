import { expect, test } from "vitest";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import { DAY_HEAD_PX, dayHeadFor, itemAt, itemsHeight, pastDayLabel, pastDays, pastItems } from "./pastDays";

const row = (symbol: string, day: string): ScreenerHistoryRow => ({ symbol, name: symbol, day, close: 1_000, changeRate: 1, tradedMillionWon: 1 });
const rows = [row("A", "2026-12-18"), row("B", "2026-12-18"), row("A", "2026-12-16")];
const days = [{ day: "2026-12-16", count: 1 }, { day: "2026-12-17", count: 0 }, { day: "2026-12-18", count: 2 }];

test("날짜마다 머리를 하나 두고 그 아래에 그날 종목을 잇는다", () => {
  const items = pastItems(rows, days, 46);
  expect(items.map((item) => (item.kind === "day" ? `${item.day}:${item.count}` : item.row.symbol))).toEqual(["2026-12-18:2", "A", "B", "2026-12-16:1", "A"]);
  expect(items.map((item) => item.top)).toEqual([0, DAY_HEAD_PX, DAY_HEAD_PX + 46, DAY_HEAD_PX + 92, DAY_HEAD_PX * 2 + 92]);
  expect(itemsHeight(items)).toBe(DAY_HEAD_PX * 2 + 46 * 3);
  expect([0, DAY_HEAD_PX - 1, DAY_HEAD_PX, DAY_HEAD_PX + 92].map((y) => itemAt(items, y))).toEqual([0, 0, 1, 3]);
});

test("종목이 없는 날을 고르면 그 앞의 가까운 날로 간다", () => {
  const items = pastItems(rows, days, 46);
  expect(dayHeadFor(items, "2026-12-17")?.day).toBe("2026-12-16");
  expect(dayHeadFor(items, "2026-12-18")?.day).toBe("2026-12-18");
  expect(dayHeadFor(items, "2026-12-01")?.day).toBe("2026-12-16");
  expect(dayHeadFor([], "2026-12-01")).toBeNull();
});

test("서버가 날짜별 건수를 주지 않으면 받은 종목으로 센다", () => {
  expect(pastDays({ days, rows })).toBe(days);
  expect(pastDays({ rows })).toEqual([{ day: "2026-12-16", count: 1 }, { day: "2026-12-18", count: 2 }]);
});

test("다른 해의 날짜에만 연도를 붙인다", () => {
  expect(pastDayLabel("2026-12-30", "2026")).toBe("12월 30일 (수)");
  expect(pastDayLabel("2025-12-22", "2026")).toBe("2025년 12월 22일 (월)");
});
