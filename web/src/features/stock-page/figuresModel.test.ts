import { describe, expect, test } from "vitest";
import type { CompanyFigures } from "../../api/generated/CompanyFigures";
import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import { companyBook, figureNote, figuresHeadline, formatFigure, pairedValues, PAIRS, perShareSteps, reasonsOf, spansOf, valuationDays, valuationSummary, yearBefore } from "./figuresModel";
import type { DayClose } from "./stockPageModel";

const row = (year: number, quarter: number | null, values: Partial<CompanyFigures>): CompanyFigures => ({ year, quarter, announcedAt: null, disclosedAt: null, operatingCashFlow: null, capitalSpending: null, dividendsPaid: null, treasuryPurchases: null, ownerProfit: null, ownerEquity: null, ...values });
const page = (quarters: CompanyFigures[], shareCount: number | null = 10): CompanyFiguresPage => ({ symbol: "005930", quarters, years: [], inventories: [], announcedProfits: [], filings: [], restated: [], shareCount });
const day = (date: string, close: number): DayClose => ({ date, close, volume: 1, high: close, low: close });

const REPORTS = ["11013", "11012", "11014", "11011"];
const profits = (points: readonly (readonly [number, number, number])[]) => ({
  series: ["operating_income", "revenue"].map((metric) => ({ metric, points: points.map(([businessYear, quarter, value]) => ({ businessYear, reportCode: REPORTS[quarter - 1]!, status: "available", value })) })),
}) as unknown as FinancialsPage;

describe("이유가 되는 숫자", () => {
  const spent = (year: number, quarter: number, capitalSpending: number) => row(year, quarter, { operatingCashFlow: 10, capitalSpending });
  const quartersOf = (year: number) => [1, 2, 3, 4].map((quarter) => [year, quarter] as const);
  const told = [...quartersOf(2024), ...quartersOf(2025), ...quartersOf(2026)];

  test("매출과 이익률을 먼저 놓고 가장 크게 바뀐 돈의 쓰임을 하나 더한다", () => {
    const book = companyBook(profits(told.map(([year, quarter]) => [year, quarter, year * 1e8])), undefined, page(told.map(([year, quarter]) => spent(year, quarter, year === 2026 ? 4 : 1))));
    const reasons = reasonsOf(book, { year: 2026, quarter: 4 });
    expect(reasons.map(({ key, note }) => [key, note])).toEqual([["revenue", "4분기"], ["margin", "매출 100원에서 남은 영업이익"], ["capitalSpending", "최근 네 분기 합"]]);
    expect([reasons[2]!.before, reasons[2]!.now]).toEqual([formatFigure("capitalSpending", 4), formatFigure("capitalSpending", 16)]);
    expect(reasonsOf(book, { year: 2025, quarter: 4 }).map(({ key }) => key)).toEqual(["revenue", "margin"]);
    expect(reasonsOf(book, { year: 2024, quarter: 1 })).toEqual([]);
  });
});

describe("현금", () => {
  test("남은 현금과 돌려준 돈은 두 값이 다 있을 때만 낸다", () => {
    const { years } = companyBook(undefined, profits([[2025, 4, 7]]), { ...page([]), years: [
      row(2024, null, { operatingCashFlow: 5, capitalSpending: 8, dividendsPaid: 2, treasuryPurchases: 0 }),
      row(2025, null, { operatingCashFlow: 5, dividendsPaid: 2 }),
    ] });
    expect(years.freeCash).toEqual([{ year: 2024, quarter: null, value: -3 }]);
    expect(years.returned).toEqual([{ year: 2024, quarter: null, value: 2 }]);
    expect(years.operatingCashFlow).toHaveLength(2);
  });

  test("분기의 현금은 이어진 네 분기를 더하고 빠진 분기가 있으면 내지 않는다", () => {
    const spent = (year: number, quarter: number, dividendsPaid: number) => row(year, quarter, { operatingCashFlow: 5, capitalSpending: 1, dividendsPaid, treasuryPurchases: 0 });
    const rows = [spent(2025, 3, 0), spent(2025, 4, 0), spent(2026, 1, 9), spent(2026, 2, 0), spent(2026, 3, 0)];
    const { quarters } = companyBook(profits([[2025, 4, 1], [2026, 1, 2], [2026, 2, 3], [2026, 3, 4]]), undefined, page(rows));
    expect(quarters.returned).toEqual([{ year: 2026, quarter: 2, value: 9 }, { year: 2026, quarter: 3, value: 9 }]);
    expect(pairedValues(quarters, PAIRS.operatingCashFlow!).map(({ other, value }) => [other, value])).toEqual([[null, 20], [10, 20]]);
    const broken = companyBook(profits([[2026, 3, 4]]), undefined, page(rows.filter(({ quarter }) => quarter !== 1)));
    expect(broken.quarters.operatingCashFlow).toEqual([]);
  });

  test("고쳐 적은 지난 값으로 견주고, 기준이 다른 해와는 견주지 않는다", () => {
    const told = profits([[2024, 3, 90], [2025, 3, 100], [2025, 4, 50], [2026, 3, 84]]);
    const corrected = (quarter: number, value: number | null) => ({ metric: "operating_income" as const, year: 2025, quarter, value, disclosedAt: "2026-11-14" });
    const book = companyBook(told, undefined, { ...page([]), restated: [corrected(3, 80), corrected(4, null)] });
    expect(book.quarters.operatingIncome.map(({ value }) => value)).toEqual([90, 80, 84]);
    expect(yearBefore(book.quarters.operatingIncome)?.value).toBe(80);
    expect(yearBefore(book.quarters.operatingIncome.slice(0, 2))).toBeNull();
    expect(figureNote(book, "operatingIncome", "quarters")).toContain("고쳐 적은");
    expect(figureNote(book, "roe", "quarters")).not.toContain("고쳐 적은");
  });

  test("나란한 막대는 같은 분기끼리 놓고 없는 쪽은 비운다", () => {
    const { years } = companyBook(undefined, profits([[2025, 4, 7]]), { ...page([]), years: [row(2024, null, { operatingCashFlow: 5 }), row(2025, null, { operatingCashFlow: 6 })] });
    expect(pairedValues(years, PAIRS.operatingCashFlow!).map(({ other, value }) => [other, value])).toEqual([[null, 5], [7, 6]]);
  });

  test("매출이 없는 은행과 보험사는 현금 항목을 두지 않는다", () => {
    const { years } = companyBook(undefined, undefined, { ...page([]), years: [row(2025, null, { operatingCashFlow: 5, capitalSpending: 1, dividendsPaid: 2, treasuryPurchases: 0 })] });
    expect([years.operatingCashFlow, years.capitalSpending, years.freeCash]).toEqual([[], [], []]);
    expect(years.returned).toHaveLength(1);
  });

  test("배당을 모르는 분기는 배당과 자사주 그래프에서 뺀다", () => {
    const { years } = companyBook(undefined, undefined, { ...page([]), years: [row(2024, null, { treasuryPurchases: 0 }), row(2025, null, { dividendsPaid: 2, treasuryPurchases: 0 })] });
    expect(pairedValues(years, PAIRS.returned!).map(({ year, other }) => [year, other])).toEqual([[2025, 2]]);
  });

  test("최근 분기 값이 없으면 연간으로, 연간도 오래됐으면 보이지 않는다", () => {
    const quarterly = profits([[2025, 4, 7], [2026, 1, 7]]);
    const spent = { operatingCashFlow: 5, capitalSpending: 1 };
    const yearTo = (year: number, quarter: number) => [3, 2, 1, 0].map((back) => row(year - (back >= quarter ? 1 : 0), ((quarter - back + 3) % 4) + 1, spent));
    const book = (quarters: CompanyFigures[], years: CompanyFigures[]) => companyBook(quarterly, profits([[2025, 4, 7]]), { ...page(quarters), years });
    expect(spansOf(book(yearTo(2026, 1), [row(2025, null, spent)]), "freeCash")).toEqual(["quarters", "years"]);
    expect(spansOf(book(yearTo(2025, 4), [row(2025, null, spent)]), "freeCash")).toEqual(["years"]);
    expect(spansOf(book(yearTo(2022, 1), [row(2022, null, spent)]), "freeCash")).toEqual([]);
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
