import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { IndexMembers } from "../../api/generated/IndexMembers";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { formatEokScale, formatPrice, MINUS } from "../../lib/format";
import { isEtfOrEtn, KIND_LABEL, MARKET_LABEL } from "../../lib/symbol";

export interface CardBadge {
  readonly text: string;
  readonly off?: boolean;
}

export function cardBadges(info: SymbolInfo, members: IndexMembers | undefined): readonly CardBadge[] {
  const isIn = (codes: readonly string[] | undefined) => codes?.includes(info.code) === true;
  return [
    { text: isEtfOrEtn(info.kind) ? KIND_LABEL[info.kind] : MARKET_LABEL[info.market] },
    ...(isIn(members?.kospi200) ? [{ text: "코스피200" }] : []),
    ...(isIn(members?.kosdaq150) ? [{ text: "코스닥150" }] : []),
    ...(isIn(members?.krx300) ? [{ text: "KRX300" }] : []),
    info.nxtEnabled ? { text: "NXT" } : { text: "KRX만", off: true },
    ...(info.marginRate === undefined ? [] : [{ text: `증 ${info.marginRate}%` }]),
  ];
}

export interface YearRange {
  readonly low: number;
  readonly high: number;
  readonly spot: number;
  readonly story: string;
}

export function yearRange(price: number | null, facts: Fundamentals | undefined): YearRange | null {
  const low = facts?.low52w ?? null;
  const high = facts?.high52w ?? null;
  if (price === null || low === null || high === null || high <= low) return null;
  const below = Math.round((1 - price / high) * 100);
  return {
    low,
    high,
    spot: Math.max(0, Math.min(1, (price - low) / (high - low))),
    story: price >= high ? "최고가" : price <= low ? "최저가" : below === 0 ? "최고가 바로 아래" : `최고가보다 ${below}% 낮음`,
  };
}

const SHOWN_DAYS = 5;

export interface NetBuying {
  readonly name: string;
  readonly totalMillionWon: number;
  readonly heights: readonly number[];
}

export function netBuying(days: readonly InvestorDay[]): readonly NetBuying[] {
  const recent = days.toSorted((a, b) => a.day.localeCompare(b.day)).slice(-SHOWN_DAYS);
  if (recent.length === 0) return [];
  const peak = Math.max(1, ...recent.flatMap((day) => [Math.abs(day.foreign), Math.abs(day.institution)]));
  const rowOf = (name: string, key: "foreign" | "institution"): NetBuying => ({
    name,
    totalMillionWon: recent.reduce((sum, day) => sum + day[key], 0),
    heights: recent.map((day) => day[key] / peak),
  });
  return [rowOf("외국인", "foreign"), rowOf("기관", "institution")];
}

const SHARES_PER_EOK = 1e8;
const SHARES_PER_MAN = 1e4;

export function formatShareCount(shares: number): string {
  const eok = shares / SHARES_PER_EOK;
  if (eok >= 10) return `${eok.toFixed(1)}억주`;
  if (eok >= 1) return `${eok.toFixed(2)}억주`;
  return shares >= SHARES_PER_MAN ? `${formatPrice(Math.round(shares / SHARES_PER_MAN), false)}만주` : `${formatPrice(shares, false)}주`;
}

const signed = (value: number, digits: number) => `${value < 0 ? MINUS : ""}${Math.abs(value).toFixed(digits)}`;

export function stockFigures(facts: Fundamentals): readonly (readonly [string, string])[] {
  const percent = (value: number | null, digits: number) => (value === null ? "—" : `${signed(value, digits)}%`);
  const times = (value: number | null) => (value === null ? "—" : `${signed(value, 1)}배`);
  const isLoss = facts.per === null && facts.eps !== null && facts.eps < 0;
  return [
    ["시가총액", facts.marketCap === null ? "—" : formatEokScale(facts.marketCap)],
    ["PER", isLoss ? "적자" : times(facts.per)],
    ["PBR", times(facts.pbr)],
    ["ROE", percent(facts.roe, 1)],
    ["외국인 보유", percent(facts.foreignExhaustionRate, 1)],
    ["신용비율", percent(facts.creditRate, 2)],
  ];
}

const SHOWN_YEARS = 4;
const QUARTER_REPORTS = [["11013", "1분기"], ["11012", "2분기"], ["11014", "3분기"]] as const;

export interface YearResult {
  readonly year: number;
  readonly until: string | null;
  readonly profit: number;
  readonly revenueHeight: number;
  readonly profitHeight: number;
}

interface YearSoFar {
  readonly quarters: number;
  readonly amount: number;
}

const pointsOf = (page: FinancialsPage | undefined, metric: FinancialMetric) => page?.series.find((series) => series.metric === metric)?.points ?? [];

function yearSoFar(page: FinancialsPage | undefined, metric: FinancialMetric, year: number): YearSoFar | null {
  let summed = 0;
  let found: YearSoFar | null = null;
  for (const [index, [reportCode]] of QUARTER_REPORTS.entries()) {
    const point = pointsOf(page, metric).find((candidate) => candidate.businessYear === year && candidate.reportCode === reportCode);
    const reported = point?.inputs.filter((input) => input.businessYear === year && input.reportCode === reportCode && input.usage === "value" && input.role === "thstrm_amount") ?? [];
    const [input] = reported;
    if (reported.length !== 1 || input === undefined || input.amount === null || input.status !== "available") break;
    summed += Number(input.amount);
    if (summed !== Number(input.fields.thstrm_add_amount)) break;
    found = { quarters: index + 1, amount: summed };
  }
  return found;
}

export function yearResults(annual: FinancialsPage | undefined, quarterly?: FinancialsPage): readonly YearResult[] {
  const valuesOf = (metric: FinancialMetric) =>
    new Map(pointsOf(annual, metric).flatMap((point) => (point.status === "available" && point.value !== null ? [[point.businessYear, point.value] as const] : [])));
  const revenues = valuesOf("revenue");
  const years = [...valuesOf("operating_income")].toSorted(([a], [b]) => a - b).slice(-SHOWN_YEARS)
    .map(([year, profit]) => ({ year, until: null as string | null, profit, revenue: revenues.get(year) ?? 0 }));
  const lastYear = years.at(-1)?.year;
  const profitSoFar = lastYear === undefined ? null : yearSoFar(quarterly, "operating_income", lastYear + 1);
  if (lastYear !== undefined && profitSoFar !== null) {
    const revenueSoFar = yearSoFar(quarterly, "revenue", lastYear + 1);
    years.push({
      year: lastYear + 1,
      until: `${QUARTER_REPORTS[profitSoFar.quarters - 1]![1]}까지`,
      profit: profitSoFar.amount,
      revenue: revenueSoFar?.quarters === profitSoFar.quarters ? revenueSoFar.amount : 0,
    });
  }
  const peakRevenue = Math.max(1, ...years.map(({ revenue }) => revenue));
  const peakProfit = Math.max(1, ...years.map(({ profit }) => Math.abs(profit)));
  return years.map(({ year, until, profit, revenue }) => ({ year, until, profit, revenueHeight: Math.max(0, revenue) / peakRevenue, profitHeight: Math.abs(profit) / peakProfit }));
}

export const formatSignedWon = (won: number): string => `${won < 0 ? MINUS : ""}${formatEokScale(Math.abs(won))}`;
