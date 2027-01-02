import { describe, expect, test } from "vitest";
import type { CompanyFigures } from "../../api/generated/CompanyFigures";
import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import { companyBook, figuresHeadline, formatFigure, pairedValues, PAIRS, perShareSteps, spansOf, valuationDays, valuationSummary, yearBefore } from "./figuresModel";
import type { DayClose } from "./stockPageModel";

const row = (year: number, quarter: number | null, values: Partial<CompanyFigures>): CompanyFigures => ({ year, quarter, announcedAt: null, disclosedAt: null, operatingCashFlow: null, capitalSpending: null, dividendsPaid: null, treasuryPurchases: null, ownerProfit: null, ownerEquity: null, ...values });
const page = (quarters: CompanyFigures[], earningShares: number | null = 10): CompanyFiguresPage => ({ symbol: "005930", quarters, years: [], inventories: [], announcedProfits: [], filings: [], earningShares });
const day = (date: string, close: number): DayClose => ({ date, close, volume: 1, high: close, low: close });

const REPORTS = ["11013", "11012", "11014", "11011"];
const profits = (points: readonly (readonly [number, number, number])[]) => ({
  series: ["operating_income", "revenue"].map((metric) => ({ metric, points: points.map(([businessYear, quarter, value]) => ({ businessYear, reportCode: REPORTS[quarter - 1]!, status: "available", value })) })),
}) as unknown as FinancialsPage;

describe("현금", () => {
  test("남은 현금과 돌려준 돈은 두 값이 다 있을 때만 낸다", () => {
    const { quarters } = companyBook(profits([[2026, 2, 7]]), undefined, page([
      row(2026, 1, { operatingCashFlow: 5, capitalSpending: 8, dividendsPaid: 2, treasuryPurchases: 0 }),
      row(2026, 2, { operatingCashFlow: 5, dividendsPaid: 2 }),
    ]));
    expect(quarters.freeCash).toEqual([{ year: 2026, quarter: 1, value: -3 }]);
    expect(quarters.returned).toEqual([{ year: 2026, quarter: 1, value: 2 }]);
    expect(quarters.operatingCashFlow).toHaveLength(2);
  });

  test("나란한 막대는 같은 분기끼리 놓고 없는 쪽은 비운다", () => {
    const { quarters } = companyBook(profits([[2026, 2, 7]]), undefined, page([row(2026, 1, { operatingCashFlow: 5 }), row(2026, 2, { operatingCashFlow: 6 })]));
    expect(pairedValues(quarters, PAIRS.operatingCashFlow!).map(({ other, value }) => [other, value])).toEqual([[null, 5], [7, 6]]);
  });

  test("매출이 없는 은행과 보험사는 현금 항목을 두지 않는다", () => {
    const { quarters } = companyBook(undefined, undefined, page([row(2026, 1, { operatingCashFlow: 5, capitalSpending: 1, dividendsPaid: 2, treasuryPurchases: 0 })]));
    expect([quarters.operatingCashFlow, quarters.capitalSpending, quarters.freeCash]).toEqual([[], [], []]);
    expect(quarters.returned).toHaveLength(1);
  });

  test("배당을 모르는 분기는 배당과 자사주 그래프에서 뺀다", () => {
    const { quarters } = companyBook(undefined, undefined, page([row(2026, 1, { treasuryPurchases: 0 }), row(2026, 2, { dividendsPaid: 2, treasuryPurchases: 0 })]));
    expect(pairedValues(quarters, PAIRS.returned!).map(({ quarter, other }) => [quarter, other])).toEqual([[2, 2]]);
  });

  test("최근 분기 값이 없으면 연간으로, 연간도 오래됐으면 보이지 않는다", () => {
    const quarterly = profits([[2025, 4, 7], [2026, 1, 7]]);
    const spent = { operatingCashFlow: 5, capitalSpending: 1 };
    const book = (quarters: CompanyFigures[], years: CompanyFigures[]) => companyBook(quarterly, profits([[2025, 4, 7]]), { ...page(quarters), years });
    expect(spansOf(book([row(2026, 1, spent)], [row(2025, null, spent)]), "freeCash")).toEqual(["quarters", "years"]);
    expect(spansOf(book([row(2025, 4, spent)], [row(2025, null, spent)]), "freeCash")).toEqual(["years"]);
    expect(spansOf(book([row(2022, 1, spent)], [row(2022, null, spent)]), "freeCash")).toEqual([]);
  });

  test("1년 전은 같은 분기를 찾는다", () => {
    const series = [{ year: 2025, quarter: 3, value: 1 }, { year: 2025, quarter: 4, value: 2 }, { year: 2026, quarter: 3, value: 3 }];
    expect(yearBefore(series)?.value).toBe(1);
    expect(yearBefore(series.slice(1))).toBeNull();
    expect(formatFigure("freeCash", -13.5e12)).toBe("−13.5조");
    expect(formatFigure("margin", 9.96)).toBe("10.0%");
  });

  test("제목은 늘고 준 정도와 적자를 가려 말한다", () => {
    const say = (before: number, now: number) => figuresHeadline(companyBook(profits([[2025, 3, before * 1e8], [2026, 3, now * 1e8]]), undefined, undefined));
    expect(say(10, 30)).toBe("3분기 영업이익은 1년 전의 3.0배입니다");
    expect(say(100, 80)).toBe("3분기 영업이익은 1년 전보다 20% 줄었습니다");
    expect(say(-10, 30)).toBe("3분기 영업이익은 30.0억으로 1년 전 적자에서 벗어났습니다");
    expect(say(10, -30)).toBe("3분기에 영업손실 30.0억을 냈습니다");
  });
});

describe("주가와 견준 값", () => {
  const quarters = [1, 2, 3, 4].map((quarter) => row(2025, quarter, { ownerProfit: 100, ownerEquity: 1_000, disclosedAt: `2026-0${quarter}-10` }));

  test("주당순이익은 이어진 네 분기가 있을 때만 낸다", () => {
    expect(perShareSteps(page(quarters)).map(({ per, pbr }) => [per, pbr])).toEqual([[null, 100], [null, 100], [null, 100], [40, 100]]);
    expect(perShareSteps(page(quarters.filter(({ quarter }) => quarter !== 2).concat(row(2026, 1, { ownerProfit: 100, disclosedAt: "2026-05-10" })))).every(({ per }) => per === null)).toBe(true);
    expect(perShareSteps(page(quarters, null))).toEqual([]);
  });

  test("늦게 공시한 지난 분기가 새 분기 값을 덮지 않는다", () => {
    const late = [row(2026, 1, { ownerEquity: 1_000, disclosedAt: "2026-09-01" }), row(2026, 2, { ownerEquity: 2_000, disclosedAt: "2026-08-14" })];
    expect(perShareSteps(page(late))).toEqual([{ from: "2026-08-14", per: null, pbr: 200 }]);
  });

  test("공시한 날부터 새 값을 쓴다", () => {
    const steps = [{ from: "2026-04-10", per: 40, pbr: null }, { from: "2026-05-10", per: -5, pbr: null }];
    const days = valuationDays([day("2026-04-09", 400), day("2026-04-10", 400), day("2026-05-11", 400)], steps, "per");
    expect(days.map(({ base, times }) => [base, times])).toEqual([[null, null], [40, 10], [-5, null]]);
    expect(valuationSummary(days, "per", "1년 동안")).toBe("1년 동안 주가는 0.0% 올랐습니다. 지금은 적자라 PER이 없습니다.");
  });

  test("한 문장은 주가와 주당순이익과 배수를 함께 말한다", () => {
    const days = valuationDays([day("2026-04-10", 400), day("2026-05-11", 1_000)], [{ from: "2026-04-10", per: 40, pbr: null }, { from: "2026-05-10", per: 50, pbr: null }], "per");
    expect(valuationSummary(days, "per", "3년 동안")).toBe("3년 동안 주가는 2.5배가 됐습니다. 주당순이익은 25.0% 올랐습니다. PER은 10.0배에서 20.0배가 됐습니다.");
  });
});
