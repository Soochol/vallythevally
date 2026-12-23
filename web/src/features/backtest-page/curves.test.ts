import { expect, test } from "vitest";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { drawdownWithin, ALL, curvesOf, dateTicks, episodes, episodeText, focusFits, heatOf, pickableMonths, heightOf, inMonth, lengthBetween, narrowedSpan, niceTicks, plotted, rangeOf, rebased, valueScale, valueTicks } from "./curves";

const point = (date: string, equity: number, drawdown = 0) => ({ date, equity, drawdown });

function result(overrides: Partial<BacktestResult> = {}): BacktestResult {
  const base = { startEquity: 1_000 } as BacktestResult["metrics"];
  return {
    generation: 1,
    name: "",
    period: "1D",
    firstDay: null,
    lastDay: null,
    stocks: 1,
    survivorsOnly: false,
    delisted: 0,
    badges: [],
    params: [],
    metrics: base,
    equity: [point("2024-01-02", 1_000), point("2024-01-03", 1_250), point("2024-01-04", 990, 0.1)],
    ghost: [],
    monthly: [],
    trades: [],
    tradeCount: 0,
    elapsedMs: 0,
    benchmark: null, columns: { reasons: [], returnPct: [], profit: [], barsHeld: [], mfePct: [], maePct: [], reason: [], regime: [], codes: [], code: [], entryDay: [], entryMinute: [], stopLossPct: null, closed: 0 },
    ...overrides,
  };
}

test("곡선은 시작 자산 = 100으로 맞추고, 자료가 없는 환상·벤치마크 곡선은 범례에서 뺀다", () => {
  const alone = curvesOf(result(), null);
  expect(alone.lines.map((line) => [line.key, line.label])).toEqual([["b", "수익곡선"]]);
  expect(alone.lines[0]!.values).toEqual([100, 125, 99]);
  expect([alone.bars, alone.pinned, alone.illusion]).toEqual([3, false, null]);
  expect(alone.drawdown).toEqual([0, 0, 0.1]);
  const pinned = curvesOf(result({ ghost: [point("2024-01-03", 1_200)] }), { name: "기준", result: result({ equity: [point("2024-01-01", 1_000), point("2024-01-03", 1_000)] }) });
  expect(pinned.dates).toEqual(["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04"]);
  expect(pinned.lines.map((line) => [line.key, line.label, line.values])).toEqual([
    ["b", "B 지금", [null, 100, 125, 99]],
    ["a", "A 기준", [100, null, 100, null]],
    ["ghost", "비용이 없다면", [null, null, 120, null]],
  ]);
  expect(pinned.drawdown).toEqual([null, 0, 0, 0.1]);
});

test("보이는 구간은 날짜로 기억해 결과가 바뀌어도 같은 날을 가리키고, 달 칸은 앞달 마지막 봉부터 그 달 끝까지다", () => {
  const dates = ["2024-01-30", "2024-01-31", "2024-02-01", "2024-02-02", "2024-03-04"];
  expect(narrowedSpan(dates, ALL)).toBeNull();
  expect(narrowedSpan(dates, { kind: "range", from: "2024-01-31", to: "2024-02-03" })).toEqual({ from: 1, to: 3 });
  expect(narrowedSpan(dates, { kind: "range", from: "2024-05-01", to: "2024-06-01" })).toBeNull();
  expect(narrowedSpan(dates, { kind: "month", month: "2024-02" })).toEqual({ from: 1, to: 3 });
  expect(narrowedSpan(dates, { kind: "month", month: "2024-01" })).toEqual({ from: 0, to: 1 });
  expect(narrowedSpan(dates, { kind: "month", month: "2024-07" })).toBeNull();
  expect(narrowedSpan(["2024-01-31", "2024-02-29", "2024-03-29"], { kind: "month", month: "2024-01" })).toBeNull();
  expect(rangeOf(dates, 3, 1)).toEqual({ kind: "range", from: "2024-01-31", to: "2024-02-02" });
  expect(rangeOf(dates, 2, 2)).toBeNull();
});

test("일봉에서 고른 구간은 분봉에서 그 마지막 날 전체를 담고, 분봉에서 고른 구간은 일봉에서 첫날과 끝날을 담는다", () => {
  const minutes = ["2025-03-28 15:20", "2025-03-31 09:00", "2025-03-31 15:20", "2025-04-01 09:00"];
  expect(narrowedSpan(minutes, { kind: "range", from: "2025-03-28", to: "2025-03-31" })).toEqual({ from: 0, to: 2 });
  expect(narrowedSpan(minutes, { kind: "month", month: "2025-03" })).toEqual({ from: 0, to: 2 });
  const daily = ["2025-03-27", "2025-03-28", "2025-03-31", "2025-04-01"];
  expect(narrowedSpan(daily, { kind: "range", from: "2025-03-28 15:20", to: "2025-03-31 09:00" })).toEqual({ from: 1, to: 2 });
});

test("보는 범위는 수익곡선에 그리는 날짜(고정한 A 포함)에서 좁힐 수 있을 때만 맞는다", () => {
  const run = result();
  const alone = curvesOf(run, null).dates;
  const months = [{ year: 2024, month: 1, value: 0.1 }];
  expect(focusFits(ALL, alone, months)).toBe(true);
  expect(focusFits({ kind: "month", month: "2024-01" }, alone, months)).toBe(true);
  expect(focusFits({ kind: "month", month: "2024-02" }, alone, months)).toBe(false);
  expect(focusFits({ kind: "range", from: "2024-01-02", to: "2024-01-03" }, alone, months)).toBe(true);
  const onlyA = { kind: "range", from: "2023-12-01", to: "2023-12-02" } as const;
  expect(focusFits(onlyA, alone, months)).toBe(false);
  const withA = curvesOf(run, { name: "A", result: result({ equity: [point("2023-12-01", 1_000), point("2023-12-02", 1_010)] }) }).dates;
  expect(focusFits(onlyA, withA, months)).toBe(true);
  expect(focusFits({ kind: "month", month: "2024-01" }, ["2024-01-31", "2024-02-29"], months)).toBe(false);
  expect(focusFits({ kind: "month", month: "2024-01" }, alone, [])).toBe(false);
  expect(rangeOf(alone, 1, 7)).toBeNull();
  expect(rangeOf(alone, -1, 1)).toBeNull();
});

test("고를 수 있는 달은 수익곡선을 그 달로 좁힐 수 있는 달과 같다", () => {
  const dates = ["2024-01-31", "2024-02-29", "2024-03-28", "2024-03-29", "2024-04-30 09:00", "2024-04-30 09:01"];
  const months = ["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"];
  expect([...pickableMonths(dates)]).toEqual(["2024-02", "2024-03", "2024-04"]);
  expect(months.filter((month) => narrowedSpan(dates, { kind: "month", month }) !== null)).toEqual(["2024-02", "2024-03", "2024-04"]);
  expect([...pickableMonths(["2024-01-02", "2024-01-03"])]).toEqual(["2024-01"]);
});

test("보이는 구간의 첫 값을 100으로 다시 맞추고 값 축은 100을 늘 담는다", () => {
  expect(rebased([null, 50, 100, null, 75], { from: 1, to: 4 })).toEqual([100, 200, null, 150]);
  expect(rebased([null, null], { from: 0, to: 1 })).toEqual([null, null]);
  expect(rebased([0, 50, 100], { from: 0, to: 2 })).toEqual([0, 100, 200]);
  const linear = valueScale([[120, 140]], false);
  expect(linear.lo).toBeLessThan(100);
  expect(heightOf(linear, linear.hi)).toBe(0);
  expect(heightOf(linear, linear.lo)).toBe(1);
  const log = valueScale([[50, 200]], true);
  expect(heightOf(log, 100)).toBeCloseTo(Math.log(log.hi / 100) / Math.log(log.hi / 50));
  expect(niceTicks(93, 141, 5)).toEqual([100, 110, 120, 130, 140]);
  expect(niceTicks(0, 18.2, 3)).toEqual([0, 5, 10, 15]);
  expect(valueTicks(valueScale([[100, 10_000]], true), 5)).toEqual([100, 200, 500, 1_000, 2_000, 5_000, 10_000]);
  expect(valueTicks(valueScale([[100, 1e6]], true), 5)).toEqual([100, 1_000, 10_000, 100_000, 1_000_000]);
  expect(valueTicks(valueScale([[120, 140]], true), 5)).toEqual([100, 110, 120, 130, 140]);
});

test("날짜 눈금은 연·분기·월·일 경계 가운데 여섯 개 이하로 들어가는 가장 굵은 단위를 쓴다", () => {
  const years = ["2019-12-30", "2020-06-01", "2021-01-04", "2022-01-03", "2023-01-02"];
  expect(dateTicks(years, { from: 0, to: 4 }, 6)).toEqual([
    { at: 1, label: "2020" },
    { at: 2, label: "2021" },
    { at: 3, label: "2022" },
    { at: 4, label: "2023" },
  ]);
  const days = ["2024-03-04", "2024-03-05", "2024-03-06"];
  expect(dateTicks(days, { from: 0, to: 2 }, 6)).toEqual([
    { at: 1, label: "03-05" },
    { at: 2, label: "03-06" },
  ]);
  const minutes = ["2024-03-04 09:00", "2024-03-04 09:01", "2024-03-04 09:02", "2024-03-04 09:03"];
  expect(dateTicks(minutes, { from: 0, to: 3 }, 2).map((tick) => tick.label)).toEqual(["03-04 09:01", "03-04 09:02"]);
});

test("깊은 낙폭은 고점에서 회복까지를 한 번으로 세고 깊은 순으로 번호를 붙인다", () => {
  const dates = ["2024-01-01", "2024-01-11", "2024-01-21", "2024-02-01", "2024-02-11", "2024-03-01", "2024-03-11"];
  const drawdown = [0, 0.05, 0.12, 0, 0.03, 0.2, 0.15];
  const found = episodes(dates, drawdown, { from: 0, to: 6 }, 5);
  expect(found.map((e) => [e.rank, e.start, e.trough, e.end, e.depth, e.length, e.recovered])).toEqual([
    [1, 3, 5, 6, 0.2, "39일", false],
    [2, 0, 2, 3, 0.12, "31일", true],
  ]);
  expect(episodeText(found[0]!)).toBe("−20.0% · 39일 · 회복 전");
  expect(episodeText(found[1]!)).toBe("−12.0% · 31일");
  expect(episodes(dates, drawdown, { from: 1, to: 3 }, 5).map((e) => [e.start, e.end])).toEqual([[1, 3]]);
  expect(episodes(dates, drawdown, { from: 0, to: 6 }, 1)).toHaveLength(1);
  const gappy = [0, null, 0.1, null, 0, 0.05, null];
  expect(episodes(dates, gappy, { from: 0, to: 6 }, 5).map((e) => [e.start, e.trough, e.end, e.recovered])).toEqual([
    [0, 2, 4, true],
    [4, 5, 5, false],
  ]);
  expect(lengthBetween("2024-03-04 09:01", "2024-03-04 15:20")).toBe("6시간 19분");
  expect(lengthBetween("2024-03-04 09:01", "2024-03-04 09:40")).toBe("39분");
  expect(lengthBetween("2024-03-04 15:00", "2024-03-06 09:10")).toBe("2일");
});

test("월별 히트맵은 해마다 연간 복리와 달마다 평균을 낸다", () => {
  const heat = heatOf([
    { year: 2023, month: 1, value: 0.1 },
    { year: 2023, month: 2, value: -0.1 },
    { year: 2024, month: 1, value: 0.2 },
  ]);
  expect(heat.rows.map((row) => row.year)).toEqual([2024, 2023]);
  expect(heat.rows[1]!.total).toBeCloseTo(1.1 * 0.9 - 1);
  expect(heat.rows[0]!.cells.slice(0, 3)).toEqual([0.2, null, null]);
  expect(heat.averages[0]).toBeCloseTo(0.15);
  expect(heat.averages[1]).toBeCloseTo(-0.1);
  expect(heat.averages[2]).toBeNull();
});

test("달로 거른 거래는 그 달에 진입했거나 청산한 거래다", () => {
  const trade = (entryDate: string, exitDate: string | null) => ({ entryDate, exitDate }) as BacktestTrade;
  expect(inMonth(trade("2024-02-27", "2024-03-02"), "2024-03")).toBe(true);
  expect(inMonth(trade("2024-03-02", null), "2024-03")).toBe(true);
  expect(inMonth(trade("2024-01-02", "2024-02-02"), "2024-03")).toBe(false);
  expect(inMonth(trade("2024-01-02", null), null)).toBe(true);
});

test("전체를 볼 때의 곡선 끝은 첫 점이 시작 자본과 달라도 총수익률과 같다", () => {
  const curves = curvesOf(result({ equity: [point("2024-01-02", 1_100), point("2024-01-03", 1_200)] }), null);
  const span = { from: 0, to: 1 };
  expect(plotted(curves.lines[0]!.values, span, true).at(-1)).toBeCloseTo(120);
  expect(plotted(curves.lines[0]!.values, span, false).at(-1)).toBeCloseTo((1_200 / 1_100) * 100);
});

test("보이는 구간의 낙폭은 그 구간의 시작부터 센다", () => {
  expect(drawdownWithin([200, 100, 110, 121, 110], { from: 1, to: 4 })).toEqual([null, 0, 0, 0, (121 - 110) / 121]);
});
