import { describe, expect, test } from "vitest";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorSidesDay } from "../../api/generated/InvestorSidesDay";
import { amountOpacity, averageWon, daysInARow, foreignWeightWithin, linesOf, periodCovered, periodRowCount, priceChangePct, rangeAt, rangeWithin, spanBetween, totalOf, tradedWithin } from "./flow";
import { flowGraphShape, GRAPH_HEIGHT_PX, graphDayAt, labelTops } from "./flowGraph";

const day = (date: string, closeWon: number, flows: Partial<InvestorDay> = {}): InvestorDay => ({
  day: date, closeWon, changeRateBp: 0, volume: 0, turnoverMillionWon: 0, individual: 0, foreign: 0, institution: 0, financialInvestment: 0, insurance: 0, investmentTrust: 0,
  otherFinancial: 0, bank: 0, pensionFund: 0, privateFund: 0, government: 0, otherCorporation: 0, domesticForeign: 0, ...flows,
});

const ROWS = [
  day("2026-11-09", 120, { foreign: 30, individual: -5 }),
  day("2026-11-06", 110, { foreign: 20, individual: 0 }),
  day("2026-11-05", 100, { foreign: 10, individual: -5 }),
  day("2026-11-04", 80, { foreign: -7, individual: -5 }),
];
const [foreign] = linesOf("foreign");
const [individual] = linesOf("individual");

describe("기간", () => {
  test("거래일 수만큼 자르고, 1년은 오늘부터 365일 안의 날만 센다", () => {
    expect(periodRowCount(ROWS, "d5", "2026-11-09")).toBe(4);
    const long = [ROWS[0]!, day("2025-11-09", 90), day("2025-11-07", 90)];
    expect(periodRowCount(long, "y1", "2026-11-09")).toBe(2);
    expect(periodCovered(long, "y1", "2026-11-09")).toBe(true);
    expect(periodCovered(ROWS, "y1", "2026-11-09")).toBe(false);
    expect(periodCovered(ROWS, "d5", "2026-11-09")).toBe(false);
  });

  test("주가 등락은 첫날의 전날 종가에서 잰다", () => {
    expect(priceChangePct(rangeAt(ROWS, 0, 3)!)).toBeCloseTo(50);
  });

  test("전날 자료가 없으면 첫날의 등락률로 전날 종가를 되돌린다", () => {
    const rows = [day("2026-11-09", 110, { changeRateBp: 1_000 })];
    expect(priceChangePct(rangeAt(rows, 0, 1)!)).toBeCloseTo(10);
  });

  test("끌어 고른 날은 방향과 상관없이 같은 기간이다", () => {
    const span = spanBetween("2026-11-09", "2026-11-06");
    expect(span).toEqual({ from: "2026-11-06", to: "2026-11-09" });
    const range = rangeWithin(ROWS, span)!;
    expect(range.rows.map((row) => row.day)).toEqual(["2026-11-06", "2026-11-09"]);
    expect(totalOf(range.rows, foreign!)).toBe(50);
    expect(range.baseWon).toBe(100);
  });
});

describe("이어진 날과 합계", () => {
  test("가장 최근 날부터 같은 쪽으로 이어진 날만 센다", () => {
    expect(daysInARow(ROWS, foreign!)).toBe(3);
    expect(daysInARow(ROWS, individual!)).toBe(1);
    expect(daysInARow([], foreign!)).toBe(0);
  });

  test("기관의 그 외는 보험·은행·기타금융·국가를 더한다", () => {
    const others = linesOf("institution").at(-1)!;
    expect([others.label, others.of(day("2026-11-09", 1, { insurance: 1, bank: 2, otherFinancial: 4, government: 8, otherCorporation: 100 }))]).toEqual(["그 외", 15]);
  });

  test("큰 금액일수록 짙고 가장 옅어도 읽힌다", () => {
    expect([amountOpacity(0, 100), amountOpacity(50, 100), amountOpacity(-900, 100)]).toEqual([0.55, 0.78, 1]);
  });
});

describe("산 쪽과 판 쪽", () => {
  const side = (date: string, foreignWeightBp: number | null, bought: number): InvestorSidesDay => ({ day: date, individual: null, foreign: { boughtWon: bought * 100, boughtShares: bought, soldWon: 50, soldShares: 1 }, foreignWeightBp });
  const sides = new Map([side("2026-11-04", 4_500, 9), side("2026-11-05", 4_520, 1), side("2026-11-06", 4_550, 2)].map((item) => [item.day, item]));
  const rows = rangeAt(ROWS, 0, 3)!.rows;

  test("기록이 있는 날만 더해 평균가를 낸다", () => {
    const traded = tradedWithin(rows, sides, "foreign")!;
    expect(traded).toEqual({ boughtWon: 300, boughtShares: 3, soldWon: 100, soldShares: 2, days: 2 });
    expect(averageWon(traded.boughtWon, traded.boughtShares)).toBe(100);
    expect(averageWon(1, 0)).toBeNull();
    expect(tradedWithin(rows, sides, "individual")).toBeNull();
  });

  test("보유율은 마지막으로 아는 날의 값과 첫날 전날부터의 변화다", () => {
    const weight = foreignWeightWithin(rows, sides, "2026-11-04")!;
    expect(weight.pct).toBe(45.5);
    expect(weight.changePct).toBeCloseTo(0.5);
    expect(foreignWeightWithin(rows, sides, null)!.changePct).toBeCloseTo(0.3);
    expect(foreignWeightWithin(rows, new Map(), null)).toBeNull();
  });
});

describe("그래프", () => {
  test("선은 0에서 시작해 날마다 쌓이고, 막대는 한 투자자를 볼 때만 있다", () => {
    const range = rangeAt(ROWS, 0, 4)!;
    const all = flowGraphShape(range, linesOf("all"), 480, 104);
    expect(all.bars).toBeNull();
    expect(all.lines.map((line) => line.ys.length)).toEqual([5, 5, 5]);
    expect(all.lines.every((line) => Math.abs(line.ys[0]! - all.zeroY) <= 1)).toBe(true);
    const one = flowGraphShape(range, linesOf("foreign"), 480, 104);
    expect(one.bars!.up.match(/M/g)).toHaveLength(3);
    expect(one.bars!.down.match(/M/g)).toHaveLength(1);
  });

  test("가리킨 자리는 첫날과 마지막 날을 넘지 않는다", () => {
    expect([-50, 12, 200, 9_999].map((x) => graphDayAt(x, 4, 364))).toEqual([0, 0, 2, 3]);
  });

  test("선 끝 이름표는 겹치지 않고 그림 안에 남는다", () => {
    const tops = labelTops([200, 201, 202, 10, 199]);
    const sorted = [...tops].sort((a, b) => a - b);
    expect(sorted.every((top, index) => index === 0 || top - sorted[index - 1]! >= 32)).toBe(true);
    expect(Math.max(...tops)).toBeLessThanOrEqual(GRAPH_HEIGHT_PX - 32);
  });
});
