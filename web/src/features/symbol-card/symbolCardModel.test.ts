import { expect, test } from "vitest";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { cardBadges, formatShareCount, netBuying, stockFigures, yearRange, yearResults } from "./symbolCardModel";

const samsung: SymbolInfo = { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true, marginRate: 20 };
const facts: Fundamentals = { symbol: "005930", marketCap: 1.09e15, listedShares: 5_846_279_000, per: 28.51, pbr: 2.92, roe: 10.9, eps: 2_500, bps: 1, foreignExhaustionRate: 45.9, creditRate: 0.32, high52w: 380_000, low52w: 93_500, upperLimit: null, lowerLimit: null };
const texts = (info: SymbolInfo, members?: Parameters<typeof cardBadges>[1]) => cardBadges(info, members).map((badge) => badge.text);

test("뱃지는 든 지수만 보이고, 지수 자료가 없으면 지수만 빠진다", () => {
  expect(texts(samsung, { kospi200: ["005930"], kosdaq150: [], krx300: ["005930"] })).toEqual(["코스피", "코스피200", "KRX300", "NXT", "증 20%"]);
  expect(texts(samsung)).toEqual(["코스피", "NXT", "증 20%"]);
  expect(texts({ ...samsung, kind: "etf", nxtEnabled: false, marginRate: undefined })).toEqual(["ETF", "KRX만"]);
});

test("52주 자리는 값이 모자라면 없고, 범위를 벗어난 가격은 끝에 붙는다", () => {
  expect(yearRange(187_100, facts)).toMatchObject({ story: "최고가보다 51% 낮음" });
  expect(yearRange(400_000, facts)).toMatchObject({ spot: 1, story: "최고가" });
  expect(yearRange(90_000, facts)).toMatchObject({ spot: 0, story: "최저가" });
  expect(yearRange(null, facts)).toBeNull();
  expect(yearRange(187_100, { ...facts, low52w: null })).toBeNull();
});

test("순매수는 순서와 상관없이 최근 5일만 더한다", () => {
  const days = [7, 1, 6, 2, 5, 3, 4].map((day) => ({ day: `2026-11-0${day}`, foreign: -day, institution: day * 2 }) as InvestorDay);
  const [foreign, institution] = netBuying(days);
  expect(foreign).toMatchObject({ name: "외국인", totalMillionWon: -25 });
  expect(institution?.heights).toEqual([6 / 14, 8 / 14, 10 / 14, 12 / 14, 1]);
  expect(netBuying([])).toEqual([]);
});

test("적자 종목의 PER은 적자, 값이 없는 칸은 줄표다", () => {
  const figures = Object.fromEntries(stockFigures({ ...facts, per: null, eps: -100, roe: -8.4, creditRate: null }));
  expect(figures).toMatchObject({ PER: "적자", ROE: "−8.4%", 신용비율: "—" });
  expect(Object.fromEntries(stockFigures({ ...facts, per: null, eps: null })).PER).toBe("—");
});

test("주식 수는 억주와 만주로 줄인다", () => {
  expect([4_383_314_000, 100_752_000, 23_450_000, 9_000].map(formatShareCount)).toEqual(["43.8억주", "1.01억주", "2,345만주", "9,000주"]);
});

const annual = { series: [{ metric: "revenue", points: [{ businessYear: 2025, reportCode: "11011", status: "available", value: 400 }] }, { metric: "operating_income", points: [{ businessYear: 2025, reportCode: "11011", status: "available", value: 40 }] }] } as unknown as FinancialsPage;
const quarter = (reportCode: string, amount: number, cumulative: number) => ({
  businessYear: 2026, reportCode, status: "not_calculable", value: null,
  inputs: [{ businessYear: 2026, reportCode, usage: "value", role: "thstrm_amount", status: "available", amount: String(amount), fields: { thstrm_add_amount: String(cumulative) } }],
});
const quarterly = (thirdCumulative: number) => ({
  series: [
    { metric: "revenue", points: [quarter("11013", 100, 100), quarter("11012", 100, 200), quarter("11014", 100, 300)] },
    { metric: "operating_income", points: [quarter("11013", 20, 20), quarter("11012", -5, 15), quarter("11014", 10, thirdCumulative)] },
  ],
}) as unknown as FinancialsPage;

test("올해는 분기를 더한 값이 공시의 누적과 맞는 데까지만 보인다", () => {
  expect(yearResults(annual, quarterly(25)).at(-1)).toMatchObject({ year: 2026, until: "3분기까지", profit: 25, revenueHeight: 0.75 });
  expect(yearResults(annual, quarterly(99)).at(-1)).toMatchObject({ until: "2분기까지", profit: 15, revenueHeight: 0 });
  expect(yearResults(annual)).toHaveLength(1);
});
