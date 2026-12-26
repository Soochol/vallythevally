import { describe, expect, test } from "vitest";
import { lastKnownSlot, lineSegments, slotAt, slotTimeText, tickText, xTicks, yScale } from "./trafficModel";

const MIDNIGHT = Date.parse("2026-11-18T00:00:00+09:00") / 1000;

describe("yScale", () => {
  test("covers the largest value of every series with whole-number ticks from zero", () => {
    expect(yScale([[3, null], [41]])).toEqual({ top: 60, ticks: [0, 20, 40, 60] });
    expect(yScale([[1]])).toEqual({ top: 1, ticks: [0, 1] });
  });

  test("keeps an axis when nothing was ever counted", () => {
    expect(yScale([[0, null]])).toEqual({ top: 1, ticks: [0, 1] });
  });
});

describe("lineSegments", () => {
  test("cuts at unknown slots instead of joining through zero and keeps a lone value", () => {
    expect(lineSegments([1, 2, null, null, 0, null, 7])).toEqual([
      [{ slot: 0, value: 1 }, { slot: 1, value: 2 }],
      [{ slot: 4, value: 0 }],
      [{ slot: 6, value: 7 }],
    ]);
    expect(lineSegments([null])).toEqual([]);
  });
});

test("the last known slot is the latest one any series has a value for", () => {
  expect(lastKnownSlot([[1, null, null], [null, 0, null]])).toBe(1);
  expect(lastKnownSlot([[null, null]])).toBeNull();
});

test("a pointed position picks its slot and never leaves the record", () => {
  expect(slotAt(0, 100, 10)).toBe(0);
  expect(slotAt(55, 100, 10)).toBe(5);
  expect(slotAt(100, 100, 10)).toBe(9);
  expect(slotAt(-3, 100, 10)).toBe(0);
});

test("a slot is named by its Korean start time, with the date for longer ranges", () => {
  expect(slotTimeText("today", MIDNIGHT, 60, 570)).toBe("09:30");
  expect(slotTimeText("week", MIDNIGHT, 600, 147)).toBe("11월 19일 (목) 00:30");
});

test("time ticks start at midnight and thin out as the plot narrows", () => {
  expect(xTicks("today", MIDNIGHT, 60, 720, 600).map((tick) => tick.label)).toEqual(["00:00", "02:00", "04:00", "06:00", "08:00", "10:00"]);
  expect(xTicks("today", MIDNIGHT, 60, 720, 200)).toEqual([{ slot: 0, label: "00:00" }, { slot: 360, label: "06:00" }]);
  expect(xTicks("week", MIDNIGHT, 600, 7 * 144, 600).map((tick) => tick.label)).toEqual(["11.18", "11.19", "11.20", "11.21", "11.22", "11.23", "11.24"]);
});

test("axis numbers stay short once they reach ten thousand", () => {
  expect([0, 500, 5_000, 20_000, 250_000, 1_000_000].map(tickText)).toEqual(["0", "500", "5,000", "2만", "25만", "100만"]);
});
