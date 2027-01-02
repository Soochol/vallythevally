import type { CompanyFigures } from "../../api/generated/CompanyFigures";
import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { KstDate } from "../../api/generated/KstDate";
import { formatPrice, formatWon, MINUS } from "../../lib/format";
import { object, subject, topic, toward } from "../../lib/josa";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { inventoryQuarters, type InventoryQuarter, inventoryTotal, WHOLE_COMPANY } from "./inventoryModel";
import { type DayClose, quarterValues } from "./stockPageModel";

export type FigureKey = "revenue" | "operatingIncome" | "margin" | "roe" | "operatingCashFlow" | "capitalSpending" | "freeCash" | "inventory" | "finishedGoods" | "debtRatio" | "returned" | "dps";
export type ValuationKey = "per" | "pbr";
export type RowKey = FigureKey | ValuationKey;
export type Span = "quarters" | "years";

export interface PeriodValue {
  readonly year: number;
  readonly quarter: number | null;
  readonly value: number;
}

type Series = readonly PeriodValue[];

export interface CompanyBook {
  readonly quarters: Readonly<Record<FigureKey | "dividends" | "treasury", Series>>;
  readonly years: Readonly<Record<FigureKey | "dividends" | "treasury", Series>>;
}

const periodOrder = (a: PeriodValue, b: PeriodValue) => a.year - b.year || (a.quarter ?? 0) - (b.quarter ?? 0);

function reported(page: FinancialsPage | undefined, metric: FinancialMetric, span: Span): Series {
  const values = quarterValues(page, metric);
  return span === "quarters" ? values : values.map(({ year, value }) => ({ year, quarter: null, value }));
}

function pick(rows: readonly CompanyFigures[], read: (row: CompanyFigures) => number | null): Series {
  return rows.flatMap((row) => {
    const value = read(row);
    return value === null ? [] : [{ year: row.year, quarter: row.quarter, value }];
  }).toSorted(periodOrder);
}

const both = (a: number | null, b: number | null, join: (a: number, b: number) => number): number | null => (a === null || b === null ? null : join(a, b));

const samePeriod = (a: PeriodValue) => (b: PeriodValue): boolean => a.year === b.year && a.quarter === b.quarter;

function bookOf(page: FinancialsPage | undefined, rows: readonly CompanyFigures[], inventories: readonly InventoryQuarter[], span: Span): CompanyBook[Span] {
  const revenue = reported(page, "revenue", span);
  const operatingIncome = reported(page, "operating_income", span);
  const cashRows = revenue.length === 0 ? [] : rows;
  return {
    revenue,
    operatingIncome,
    margin: operatingIncome.flatMap((income) => {
      const sales = revenue.find(samePeriod(income));
      return sales === undefined || sales.value <= 0 ? [] : [{ ...income, value: (income.value / sales.value) * 100 }];
    }),
    roe: reported(page, "owner_roe", span),
    inventory: inventories.map(({ parts, ...period }) => ({ ...period, value: inventoryTotal(parts) })),
    finishedGoods: inventories.some(({ parts }) => parts.finished > 0) ? inventories.map(({ parts, ...period }) => ({ ...period, value: parts.finished })) : [],
    debtRatio: reported(page, "debt_ratio", span),
    dps: span === "years" ? reported(page, "dps", span) : [],
    operatingCashFlow: pick(cashRows, (row) => row.operatingCashFlow),
    capitalSpending: pick(cashRows, (row) => row.capitalSpending),
    freeCash: pick(cashRows, (row) => both(row.operatingCashFlow, row.capitalSpending, (cash, spent) => cash - spent)),
    dividends: pick(rows, (row) => row.dividendsPaid),
    treasury: pick(rows, (row) => row.treasuryPurchases),
    returned: pick(rows, (row) => both(row.dividendsPaid, row.treasuryPurchases, (dividends, treasury) => dividends + treasury)),
  };
}

export const companyBook = (quarterly: FinancialsPage | undefined, annual: FinancialsPage | undefined, figures: CompanyFiguresPage | undefined): CompanyBook => ({
  quarters: bookOf(quarterly, figures?.quarters ?? [], inventoryQuarters(figures?.inventories ?? [], WHOLE_COMPANY), "quarters"),
  years: bookOf(annual, figures?.years ?? [], [], "years"),
});

function isCurrent(series: Series, newest: PeriodValue | undefined): boolean {
  const last = series.at(-1);
  if (last === undefined || newest === undefined) return last !== undefined;
  return last.quarter === null ? last.year >= newest.year - 1 : periodOrder(last, newest) >= 0;
}

export const newestQuarter = (book: CompanyBook): PeriodValue | undefined => book.quarters.operatingIncome.at(-1) ?? book.quarters.roe.at(-1);

export function spansOf(book: CompanyBook, figure: FigureKey): readonly Span[] {
  const newest = newestQuarter(book);
  return (["quarters", "years"] as const).filter((span) => isCurrent(book[span][figure], newest));
}

export const yearBefore = (series: Series): PeriodValue | null => {
  const last = series.at(-1);
  return last === undefined ? null : series.find((point) => point.year === last.year - 1 && point.quarter === last.quarter) ?? null;
};

type Period = Pick<PeriodValue, "year" | "quarter">;

export const periodLabel = ({ year, quarter }: Period): string => (quarter === null ? String(year) : `${String(year).slice(2)}.${quarter}Q`);

export const periodName = ({ year, quarter }: Period): string => (quarter === null ? `${year}년` : `${year}년 ${quarter}분기`);

const PERCENT_KEYS: ReadonlySet<RowKey> = new Set<RowKey>(["margin", "roe", "debtRatio"]);

const signedText = (value: number, text: string): string => (value < 0 ? `${MINUS}${text}` : text);

export const formatTimes = (times: number): string => `${times.toFixed(1)}배`;

export function formatFigure(key: FigureKey, value: number): string {
  if (PERCENT_KEYS.has(key)) return signedText(value, `${Math.abs(value).toFixed(Math.abs(value) < 10 ? 1 : 0)}%`);
  if (value === 0) return "0원";
  return key === "dps" ? formatWon(value) : formatSignedWon(value);
}

export const ROW_NAMES: Readonly<Record<RowKey, string>> = {
  revenue: "매출",
  operatingIncome: "영업이익",
  margin: "영업이익률",
  roe: "ROE",
  operatingCashFlow: "영업현금흐름",
  capitalSpending: "설비투자",
  freeCash: "남은 현금",
  inventory: "재고",
  finishedGoods: "그중 완제품",
  debtRatio: "부채비율",
  per: "PER",
  pbr: "PBR",
  returned: "배당과 자사주",
  dps: "주당 배당금",
};

export const FIGURE_NOTES: Readonly<Record<Exclude<FigureKey, "inventory">, string>> = {
  revenue: "물건과 서비스를 팔아 번 돈 전체입니다",
  operatingIncome: "매출에서 만들고 파는 데 든 돈을 뺀 이익입니다",
  margin: "매출 100원에서 영업이익이 몇 원 남았는지 봅니다",
  roe: "주주의 돈으로 한 해에 얼마를 벌었는지 봅니다. 최근 네 분기 이익 기준입니다",
  operatingCashFlow: "영업으로 실제 들어온 현금입니다. 영업이익과 나란히 놓으면 이익이 현금으로 들어왔는지 알 수 있습니다",
  capitalSpending: "공장과 장비에 쓴 현금입니다. 영업으로 들어온 현금과 견줘 봅니다",
  freeCash: "영업현금흐름에서 설비투자를 뺀 돈입니다. 0보다 작으면 번 현금보다 설비에 더 많이 썼다는 뜻입니다",
  finishedGoods: "재고 가운데 다 만들었거나 팔려고 사 둔 물건입니다",
  debtRatio: "자기 돈 100원에 빚이 몇 원인지 봅니다",
  returned: "그 기간에 실제로 나간 배당금과 자사주를 산 돈입니다. 배당은 정한 분기와 나간 분기가 다를 수 있습니다",
  dps: "한 주에 한 해 동안 준 배당금입니다",
};

export const QUESTIONS: readonly { readonly title: string; readonly rows: readonly RowKey[] }[] = [
  { title: "얼마나 버나", rows: ["revenue", "operatingIncome", "margin", "roe"] },
  { title: "현금이 들어오나", rows: ["operatingCashFlow", "capitalSpending", "freeCash"] },
  { title: "재고와 빚은 어떤가", rows: ["inventory", "finishedGoods", "debtRatio"] },
  { title: "비싼가, 얼마나 돌려주나", rows: ["per", "pbr", "returned", "dps"] },
];

export interface FigurePair {
  readonly kind: "beside" | "stacked";
  readonly names: readonly [string, string];
  readonly keys: readonly [keyof CompanyBook["quarters"], keyof CompanyBook["quarters"]];
}

export const PAIRS: Partial<Record<FigureKey, FigurePair>> = {
  operatingCashFlow: { kind: "beside", names: ["영업이익", "영업현금흐름"], keys: ["operatingIncome", "operatingCashFlow"] },
  capitalSpending: { kind: "beside", names: ["영업현금흐름", "설비투자"], keys: ["operatingCashFlow", "capitalSpending"] },
  returned: { kind: "stacked", names: ["배당", "자사주"], keys: ["dividends", "treasury"] },
};

export interface PairedValue extends PeriodValue {
  readonly other: number | null;
}

export function pairedValues(book: CompanyBook[Span], pair: FigurePair): readonly PairedValue[] {
  const [first, second] = pair.keys;
  const pairs = book[second].map((point) => ({ ...point, other: book[first].find(samePeriod(point))?.value ?? null }));
  return pair.kind === "stacked" ? pairs.filter(({ other }) => other !== null) : pairs;
}

const QUARTERS_A_YEAR = 4;

export interface PerShareStep {
  readonly from: KstDate;
  readonly per: number | null;
  readonly pbr: number | null;
}

const quarterIndex = (row: CompanyFigures): number => row.year * QUARTERS_A_YEAR + (row.quarter ?? 0);

function withoutOlderPeriods(steps: readonly (PerShareStep & { readonly period: number })[]): readonly PerShareStep[] {
  let newest = 0;
  return steps.flatMap(({ period, ...step }) => {
    if (period < newest) return [];
    newest = period;
    return [step];
  });
}

export function perShareSteps(page: CompanyFiguresPage | undefined): readonly PerShareStep[] {
  const shares = page?.earningShares ?? null;
  if (page === undefined || shares === null) return [];
  const rows = page.quarters.toSorted((a, b) => quarterIndex(a) - quarterIndex(b));
  const steps = rows.flatMap((row, index) => {
    if (row.disclosedAt === null) return [];
    const recent = rows.slice(Math.max(0, index - QUARTERS_A_YEAR + 1), index + 1);
    const isWholeYear = recent.length === QUARTERS_A_YEAR && quarterIndex(row) - quarterIndex(recent[0]!) === QUARTERS_A_YEAR - 1;
    const profit = isWholeYear ? recent.reduce<number | null>((sum, { ownerProfit }) => both(sum, ownerProfit, (a, b) => a + b), 0) : null;
    return [{ period: quarterIndex(row), from: row.disclosedAt, per: profit === null ? null : profit / shares, pbr: row.ownerEquity === null ? null : row.ownerEquity / shares }];
  });
  return withoutOlderPeriods(steps.toSorted((a, b) => a.from.localeCompare(b.from)));
}

export interface ValuationDay {
  readonly date: KstDate;
  readonly close: number;
  readonly base: number | null;
  readonly times: number | null;
}

export function valuationDays(days: readonly DayClose[], steps: readonly PerShareStep[], key: ValuationKey): readonly ValuationDay[] {
  let next = 0;
  let base: number | null = null;
  return days.map(({ date, close }) => {
    for (; next < steps.length && steps[next]!.from <= date; next += 1) base = steps[next]![key];
    return { date, close, base, times: base === null || base <= 0 ? null : close / base };
  });
}

export const BASE_NAMES: Readonly<Record<ValuationKey, { readonly name: string; readonly detail: string }>> = {
  per: { name: "주당순이익", detail: "최근 네 분기" },
  pbr: { name: "주당순자산", detail: "최근 분기" },
};

export const formatBase = (base: number): string => signedText(base, `${formatPrice(Math.round(Math.abs(base)), false)}원`);

const TWICE = 2;

function moved(name: string, from: number, to: number): string {
  if (to / from >= TWICE) return `${topic(name)} ${(to / from).toFixed(1)}배가 됐습니다`;
  return `${topic(name)} ${Math.abs((to / from - 1) * 100).toFixed(1)}% ${to < from ? "내렸습니다" : "올랐습니다"}`;
}

export function valuationSummary(days: readonly ValuationDay[], key: ValuationKey, period: string): string | null {
  const [first, last] = [days[0], days.at(-1)];
  if (first === undefined || last === undefined) return null;
  const hasBothBases = first.base !== null && last.base !== null && first.base > 0 && last.base > 0;
  const price = [`${period} ${moved("주가", first.close, last.close)}.`, ...(hasBothBases ? [`${moved(BASE_NAMES[key].name, first.base!, last.base!)}.`] : [])].join(" ");
  const label = ROW_NAMES[key];
  if (last.times === null) return last.base === null ? price : `${price} 지금은 ${key === "per" ? "적자라" : "자본이 0보다 작아"} ${subject(label)} 없습니다.`;
  const now = formatTimes(last.times);
  if (first.times === null) return `${price} 지금 ${topic(label)} ${now}입니다.`;
  const before = formatTimes(first.times);
  return `${price} ${topic(label)} ${before === now ? `${toward(now)} 그대로입니다` : `${before}에서 ${now}가 됐습니다`}.`;
}

const grownTimes = (series: Series): number | null => {
  const [last, before] = [series.at(-1), yearBefore(series)];
  return last === undefined || before === null || before.value <= 0 || last.value <= 0 ? null : last.value / before.value;
};

function changed(times: number): string {
  if (times >= TWICE) return `1년 전의 ${times.toFixed(1)}배입니다`;
  const percent = Math.round(Math.abs(times - 1) * 100);
  return percent === 0 ? "1년 전과 비슷합니다" : `1년 전보다 ${percent}% ${times > 1 ? "늘었습니다" : "줄었습니다"}`;
}

export function figuresHeadline(book: CompanyBook): string | null {
  const last = book.quarters.operatingIncome.at(-1);
  if (last === undefined) return null;
  const before = yearBefore(book.quarters.operatingIncome);
  if (last.value < 0) return `${last.quarter}분기에 영업손실 ${object(formatSignedWon(-last.value))} 냈습니다`;
  const times = grownTimes(book.quarters.operatingIncome);
  if (before !== null && before.value < 0) return `${last.quarter}분기 영업이익은 ${formatSignedWon(last.value)}으로 1년 전 적자에서 벗어났습니다`;
  if (times === null) return `${last.quarter}분기 영업이익은 ${formatSignedWon(last.value)}입니다`;
  const cash = grownTimes(book.quarters.operatingCashFlow);
  const cashPeriod = book.quarters.operatingCashFlow.at(-1);
  const profitText = `${last.quarter}분기 영업이익은 ${changed(times)}`;
  return cash === null || cashPeriod === undefined || !samePeriod(last)(cashPeriod) ? profitText : `${profitText}. 영업으로 들어온 현금은 ${changed(cash)}`;
}
