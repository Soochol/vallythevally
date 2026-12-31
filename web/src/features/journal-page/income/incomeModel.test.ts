import { describe, expect, test } from "vitest";
import type { TradingHolding } from "../../../api/generated/TradingHolding";
import type { RealizedDaySale } from "../../../api/realizedSales";
import { generateDemoTrades } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { coverageFrom, demoIncomePeriod, heldUnits, incomeDays, incomePeriodText, incomeRange, incomeUnits, mergedHeld, monthCells, openedUnit, openingIncomePeriod, periodPresets, steppedIncome, steppedRange, sumIncome, unitLabel, type IncomeDay, type IncomePeriod, yearPage } from "./incomeModel";

const TODAY = "2026-12-31";
const FIRST = "2024-01-01";
const base = openingIncomePeriod(TODAY);
const at = (over: Partial<IncomePeriod>): IncomePeriod => ({ ...base, ...over });
const entry = (day: string, pnl: number, count = 1): IncomeDay => ({ day, buy: 1_000, sell: 1_000 + pnl, cost: 0, pnl, count, costEstimated: false });
const sale = (day: string, code: string, over: Partial<RealizedDaySale> = {}): RealizedDaySale => ({ day, code, name: code, qty: 10, buyAmt: 1_000, sellAmt: 1_200, fee: 3, tax: 2, ...over });
const holding = (code: string, over: Partial<TradingHolding> = {}): TradingHolding => ({ code, name: code, quantity: 10, sellableQuantity: 10, averagePrice: 100, currentPrice: 120, evaluationProfit: 200, profitRateCenti: 2_000, ...over });

describe("기간", () => {
  test("일간은 그달, 주간과 월간은 그해, 연간은 지난해부터 오늘까지다", () => {
    expect(incomeRange(at({ month: 11 }), FIRST, TODAY)).toEqual(["2026-11-01", "2026-11-30"]);
    expect(incomeRange(at({ grain: "week" }), FIRST, "2026-08-05")).toEqual(["2026-01-01", "2026-08-05"]);
    expect(incomeRange(at({ grain: "month", year: 2025 }), FIRST, TODAY)).toEqual(["2025-01-01", "2025-12-31"]);
    expect(incomeRange(at({ grain: "year" }), FIRST, TODAY)).toEqual(["2025-01-01", TODAY]);
  });

  test("직접 고른 기간은 단위를 바꿔도 그대로다", () => {
    const picked = ["2026-10-05", "2026-11-13"] as const;
    for (const grain of ["day", "week", "month", "year"] as const) expect(incomeRange(at({ grain, picked }), FIRST, TODAY)).toBe(picked);
  });

  test("한 칸 옮기면 달이나 해가 바뀌고 처음과 오늘을 넘지 않는다", () => {
    expect(steppedIncome(at({ month: 1 }), -1, FIRST, TODAY)).toMatchObject({ year: 2025, month: 12 });
    expect(steppedIncome(base, 1, FIRST, TODAY)).toBeNull();
    expect(steppedIncome(at({ year: 2024, month: 1 }), -1, FIRST, TODAY)).toBeNull();
    expect(steppedIncome(at({ grain: "month" }), -1, FIRST, TODAY)).toMatchObject({ year: 2025 });
    expect(steppedIncome(at({ grain: "year" }), -1, FIRST, TODAY)).toBeNull();
  });

  test("한 달 전체는 달 단위로, 다른 기간은 그 길이만큼 옮긴다", () => {
    expect(steppedRange(["2026-02-01", "2026-02-28"], 1, FIRST, TODAY)).toEqual(["2026-03-01", "2026-03-31"]);
    expect(steppedRange(["2026-12-01", TODAY], -1, FIRST, TODAY)).toEqual(["2026-11-01", "2026-11-30"]);
    expect(steppedRange(["2026-12-10", "2026-12-14"], -1, FIRST, TODAY)).toEqual(["2026-12-05", "2026-12-09"]);
    expect(steppedRange(["2026-12-20", "2026-12-29"], 1, FIRST, TODAY)).toEqual(["2026-12-30", TODAY]);
    expect(steppedRange(["2026-12-20", TODAY], 1, FIRST, TODAY)).toBeNull();
  });

  test("처음 날이 달 가운데면 그달은 처음 날부터 보이고 그 앞달로는 가지 않는다", () => {
    const first = "2025-11-27";
    const november = at({ year: 2025, month: 11 });
    expect(steppedIncome(at({ year: 2025 }), -1, first, TODAY)).toEqual(november);
    expect(incomeRange(november, first, TODAY)).toEqual([first, "2025-11-30"]);
    expect(steppedIncome(november, -1, first, TODAY)).toBeNull();
    expect(incomeRange(at({ grain: "year" }), first, TODAY)).toEqual([first, TODAY]);
  });

  test("기간이 체결이 있는 처음 날에 걸치는지 가른다", () => {
    const first = "2025-11-27";
    expect(coverageFrom(first, [first, TODAY])).toBe("whole");
    expect(coverageFrom(first, ["2025-01-01", first])).toBe("part");
    expect(coverageFrom(first, ["2025-01-01", "2025-11-26"])).toBe("none");
  });

  test("연도는 올해로 끝나는 세 해씩 넘기고 처음 해 앞은 비운다", () => {
    const oldest = "2000-01-01";
    expect(yearPage(2026, oldest, TODAY)).toEqual([2024, 2025, 2026]);
    expect(yearPage(2024, oldest, TODAY)).toEqual([2024, 2025, 2026]);
    expect(yearPage(2023, oldest, TODAY)).toEqual([2021, 2022, 2023]);
    expect(yearPage(2000, oldest, TODAY)).toEqual([2000, 2001, 2002]);
    expect(yearPage(2000, oldest, "2027-01-01")).toEqual([2000]);
  });

  test("프리셋은 오늘로 끝나고 짧은 달의 끝을 넘기지 않는다", () => {
    expect(periodPresets(FIRST, "2026-03-31").map(({ label, range }) => [label, range[0]])).toEqual([
      ["최근 1개월", "2026-03-01"],
      ["최근 3개월", "2026-01-01"],
      ["최근 6개월", "2025-10-01"],
      ["최근 9개월", "2025-07-01"],
      ["최근 12개월", "2025-04-01"],
      ["최근 2년", "2024-04-01"],
    ]);
    expect(periodPresets(FIRST, "2026-08-15")[0]!.range).toEqual(["2026-07-16", "2026-08-15"]);
  });

  test.each([
    [at({}), "2026년 12월"],
    [at({ grain: "week" }), "2026년"],
    [at({ grain: "year" }), "2025년 – 2026년"],
    [at({ picked: ["2026-12-01", TODAY] }), "12.1 – 12.31"],
    [at({ picked: ["2025-11-03", "2026-01-09"] }), "2025.11.3 – 2026.1.9"],
    [at({ picked: ["2025-11-03", "2025-11-09"] }), "2025.11.3 – 11.9"],
    [at({ picked: ["2026-12-03", "2026-12-03"] }), "12.3"],
  ])("기간 이름 %#", (period, text) => {
    expect(incomePeriodText(period, TODAY)).toBe(text);
  });
});

describe("금액", () => {
  test("실현손익이 있는 날은 그 값을 쓰고 체결로 묶인 거래를 두 번 더하지 않는다", () => {
    const trade = generateDemoTrades(TODAY, FIRST).find(({ swing }) => !swing)!;
    const sold = sale(trade.exitDay, trade.code, { qty: trade.qty, buyAmt: trade.buyAmt, sellAmt: trade.sellAmt, fee: 7, tax: 5 });
    expect(incomeDays([trade], [sold])).toEqual([
      { day: trade.exitDay, buy: trade.buyAmt, sell: trade.sellAmt, cost: 12, pnl: trade.sellAmt - trade.buyAmt - 12, count: 1, costEstimated: false },
    ]);
  });

  test("체결을 받기 전에도 받은 뒤와 금액이 같다", () => {
    const trade = generateDemoTrades(TODAY, FIRST)[0]!;
    const sold = sale(trade.exitDay, trade.code, { qty: trade.qty, buyAmt: trade.buyAmt, sellAmt: trade.sellAmt });
    expect(sumIncome(incomeDays([], [sold]))).toEqual(sumIncome(incomeDays([trade], [sold])));
  });

  test("여러 날에 나눠 판 거래는 판 날마다 금액을 나누고 마지막 날에 한 건으로 센다", () => {
    const seed = generateDemoTrades(TODAY, FIRST)[0]!;
    const sellOn = (day: string, qty: number) => ({ ...seed.sells[0]!, day, qty, price: 120 });
    const trade: JournalTrade = { ...seed, avgBuy: 100, qty: 10, buyAmt: 1_000, sellAmt: 1_200, cost: 12, costEstimated: true, exitDay: "2026-12-03", sells: [sellOn("2026-12-01", 4), sellOn("2026-12-03", 6)] };
    const days = incomeDays([trade], []);
    expect(days.map(({ day, sell, count }) => [day, sell, count])).toEqual([["2026-12-01", 480, 0], ["2026-12-03", 720, 1]]);
    expect(days[0]!.cost).toBeCloseTo(4.8);
    expect(sumIncome(days).pnl).toBeCloseTo(188);
  });

  test("주간은 월요일이 든 달에 묶고 기간 밖의 날은 뺀다", () => {
    const units = incomeUnits([entry("2026-11-27", 5), entry("2026-11-30", 10), entry("2026-12-02", -4), entry("2026-12-07", 1)], "week", ["2026-11-30", "2026-12-31"]);
    expect(units.map(({ start, pnl, dailyPnl }) => [start, pnl, dailyPnl])).toEqual([["2026-11-30", 6, [10, -4]], ["2026-12-07", 1, [1]]]);
  });

  test("보유는 현금과 신용을 종목마다 합치고 팔 때 비용을 뺀 평가손익이다", () => {
    const [held, ...rest] = heldUnits({ holdings: [holding("A", { quantity: 1_000, averagePrice: 10_000, currentPrice: 11_000 }), holding("B", { quantity: 0 })], creditHoldings: [holding("A", { quantity: 1_000, averagePrice: 10_000, currentPrice: 11_000 })] }, TODAY);
    expect(rest).toEqual([]);
    expect(held).toMatchObject({ buy: 20_000_000, sell: 22_000_000, costEstimated: true, heldName: "A" });
    expect(held!.pnl).toBe(2_000_000 - held!.cost);
    expect(held!.cost).toBeGreaterThan(0);
  });

  test("그래프에서는 보유 종목을 한 칸으로 합친다", () => {
    const held = heldUnits({ holdings: [holding("A"), holding("B", { currentPrice: 90 })], creditHoldings: [] }, TODAY);
    const [merged, ...rest] = mergedHeld(held);
    expect(rest).toEqual([]);
    expect(merged).toMatchObject({ heldName: "2종목", pnl: held[0]!.pnl + held[1]!.pnl, dailyPnl: [held[0]!.pnl + held[1]!.pnl] });
    expect(mergedHeld([])).toEqual([]);
  });
});

describe("줄 이름", () => {
  const unit = (day: string, grain: IncomePeriod["grain"]) => incomeUnits([entry(day, 1)], grain, ["2024-01-01", TODAY])[0]!;
  test.each([
    ["2026-12-30", at({}), "이번 주", "30일", "수"],
    ["2026-12-09", at({}), "1주", "9일", "수"],
    ["2026-12-01", at({}), "11월 5주", "1일", "화"],
    ["2025-12-09", at({ picked: ["2025-12-01", TODAY] }), "25년 12월 2주", "9일", "화"],
    ["2026-12-01", at({ grain: "week" }), "11월", "5주", "30 – 12월 4일"],
    ["2026-12-10", at({ grain: "week", picked: ["2026-12-09", "2026-12-20"] }), "12월", "1주", "9 – 11일"],
    ["2026-12-10", at({ grain: "month" }), "4분기", "12월", "이번 달"],
    ["2026-10-10", at({ grain: "month", picked: ["2026-10-05", TODAY] }), "4분기", "10월", "5일부터"],
    ["2026-10-10", at({ grain: "year" }), "2026년", "", "올해"],
    ["2025-10-10", at({ grain: "year", picked: ["2025-03-02", TODAY] }), "2025년", "", "3월 2일부터"],
  ] as const)("%s", (day, period, groupText, main, note) => {
    expect(unitLabel(unit(day, period.grain), period, TODAY)).toMatchObject({ groupText, main, note });
  });

  test("해를 누르면 그해의 달, 달을 누르면 그달의 날을 연다", () => {
    expect(openedUnit(unit("2025-10-10", "year"), at({ grain: "year" }))).toMatchObject({ grain: "month", year: 2025, picked: null });
    expect(openedUnit(unit("2025-10-10", "month"), at({ grain: "month", picked: ["2025-10-01", TODAY] }))).toEqual({ grain: "day", year: 2025, month: 10, picked: null });
    expect(openedUnit(unit("2026-10-10", "week"), at({ grain: "week" }))).toBeNull();
  });
});

test("달력은 월요일에서 시작하고 처음 날 앞과 오늘 뒤는 누를 수 없다", () => {
  const cells = monthCells(2026, 12, FIRST, "2026-12-10");
  expect(cells[0]).toBeNull();
  expect(cells[1]).toEqual({ day: "2026-12-01", date: 1, disabled: false });
  expect(cells.filter((cell) => cell?.disabled)).toHaveLength(21);
});

describe("예시 데이터", () => {
  test("수익 현황이 닿는 첫 해부터 달마다 판 매매가 있고, 버는 달과 잃는 달이 섞인다", () => {
    const trades = generateDemoTrades(TODAY, FIRST);
    const months = incomeUnits(incomeDays(trades, []), "month", [FIRST, TODAY]);
    expect(months).toHaveLength(36);
    expect(months.filter(({ pnl }) => pnl < 0).length).toBeGreaterThan(6);
    expect(new Set(trades.map(({ id }) => id)).size).toBe(trades.length);
  });

  test("달이 막 바뀌었으면 최근 한 달로 연다", () => {
    expect(demoIncomePeriod("2027-01-01").picked).toEqual(["2026-12-02", "2027-01-01"]);
    expect(demoIncomePeriod("2026-12-31").picked).toBeNull();
  });
});
