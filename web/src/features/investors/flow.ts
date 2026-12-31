import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorParty } from "../../api/generated/InvestorParty";
import type { InvestorPeriod } from "../../api/generated/InvestorPeriod";
import type { InvestorSidesDay } from "../../api/generated/InvestorSidesDay";
import type { InvestorTraded } from "../../api/generated/InvestorTraded";
import type { KstDate } from "../../api/generated/KstDate";
import { shiftKstDate } from "./useInvestorDays";

export const STREAK_MIN_DAYS = 3;
const YEAR_DAYS = 365;
const PERIOD_ROWS: Readonly<Record<Exclude<InvestorPeriod, "y1">, number>> = { d5: 5, d20: 20, d60: 60 };

export type SingleParty = Extract<InvestorParty, "individual" | "foreign">;
export type FlowKey = "individual" | "foreign" | "institution" | "pension" | "financialInvestment" | "investmentTrust" | "privateFund" | "others";

export interface FlowLine {
  readonly key: FlowKey;
  readonly label: string;
  readonly of: (row: InvestorDay) => number;
}

const LINES: Readonly<Record<FlowKey, FlowLine>> = {
  individual: { key: "individual", label: "개인", of: (row) => row.individual },
  foreign: { key: "foreign", label: "외국인", of: (row) => row.foreign },
  institution: { key: "institution", label: "기관", of: (row) => row.institution },
  pension: { key: "pension", label: "연기금", of: (row) => row.pensionFund },
  financialInvestment: { key: "financialInvestment", label: "금융투자", of: (row) => row.financialInvestment },
  investmentTrust: { key: "investmentTrust", label: "투신", of: (row) => row.investmentTrust },
  privateFund: { key: "privateFund", label: "사모펀드", of: (row) => row.privateFund },
  others: { key: "others", label: "그 외", of: (row) => row.insurance + row.bank + row.otherFinancial + row.government },
};

const PARTY_LINES: Readonly<Record<InvestorParty, readonly FlowLine[]>> = {
  all: [LINES.individual, LINES.foreign, LINES.institution],
  individual: [LINES.individual],
  foreign: [LINES.foreign],
  institution: [LINES.pension, LINES.financialInvestment, LINES.investmentTrust, LINES.privateFund, LINES.others],
};

export const linesOf = (party: InvestorParty): readonly FlowLine[] => PARTY_LINES[party];

export const singlePartyOf = (party: InvestorParty): SingleParty | null => (party === "individual" || party === "foreign" ? party : null);

export interface DaySpan {
  readonly from: KstDate;
  readonly to: KstDate;
}

export const spanBetween = (a: KstDate, b: KstDate): DaySpan => (a <= b ? { from: a, to: b } : { from: b, to: a });

export const inSpan = (day: KstDate, span: DaySpan): boolean => day >= span.from && day <= span.to;

export function periodRowCount(rowsDesc: readonly InvestorDay[], period: InvestorPeriod, today: KstDate): number {
  if (period !== "y1") return Math.min(rowsDesc.length, PERIOD_ROWS[period]);
  const first = shiftKstDate(today, -YEAR_DAYS);
  const older = rowsDesc.findIndex((row) => row.day < first);
  return older < 0 ? rowsDesc.length : older;
}

export function periodCovered(rowsDesc: readonly InvestorDay[], period: InvestorPeriod, today: KstDate): boolean {
  if (period !== "y1") return rowsDesc.length >= PERIOD_ROWS[period];
  return rowsDesc.length > 0 && rowsDesc[rowsDesc.length - 1]!.day <= shiftKstDate(today, -YEAR_DAYS);
}

export interface FlowRange {
  readonly rows: readonly InvestorDay[];
  readonly baseWon: number;
}

export function rangeAt(rowsDesc: readonly InvestorDay[], start: number, end: number): FlowRange | null {
  const oldest = rowsDesc[end - 1];
  if (oldest === undefined || start >= end) return null;
  const before = rowsDesc[end];
  return {
    rows: rowsDesc.slice(start, end).reverse(),
    baseWon: before !== undefined && before.closeWon > 0 ? before.closeWon : oldest.closeWon / (1 + oldest.changeRateBp / 10_000),
  };
}

export function rangeWithin(rowsDesc: readonly InvestorDay[], span: DaySpan): FlowRange | null {
  const start = rowsDesc.findIndex((row) => row.day <= span.to);
  if (start < 0) return null;
  const older = rowsDesc.findIndex((row) => row.day < span.from);
  return rangeAt(rowsDesc, start, older < 0 ? rowsDesc.length : older);
}

export function priceChangePct(range: FlowRange): number | null {
  const last = range.rows[range.rows.length - 1]!.closeWon;
  return last > 0 && range.baseWon > 0 ? (last / range.baseWon - 1) * 100 : null;
}

export const totalOf = (rows: readonly InvestorDay[], line: FlowLine): number => rows.reduce((sum, row) => sum + line.of(row), 0);

export function daysInARow(rowsDesc: readonly InvestorDay[], line: FlowLine): number {
  const side = Math.sign(rowsDesc[0] === undefined ? 0 : line.of(rowsDesc[0]));
  if (side === 0) return 0;
  const broken = rowsDesc.findIndex((row) => Math.sign(line.of(row)) !== side);
  return broken < 0 ? rowsDesc.length : broken;
}

export type SidesByDay = ReadonlyMap<KstDate, InvestorSidesDay>;

export interface TradedTotal extends InvestorTraded {
  readonly days: number;
}

export function tradedWithin(rows: readonly InvestorDay[], sides: SidesByDay, party: SingleParty): TradedTotal | null {
  const total = { boughtWon: 0, boughtShares: 0, soldWon: 0, soldShares: 0, days: 0 };
  for (const row of rows) {
    const traded = sides.get(row.day)?.[party];
    if (traded == null) continue;
    total.boughtWon += traded.boughtWon;
    total.boughtShares += traded.boughtShares;
    total.soldWon += traded.soldWon;
    total.soldShares += traded.soldShares;
    total.days += 1;
  }
  return total.days === 0 ? null : total;
}

export const averageWon = (won: number, shares: number): number | null => (shares > 0 ? won / shares : null);

export interface ForeignWeight {
  readonly pct: number;
  readonly changePct: number;
}

export function foreignWeightWithin(rows: readonly InvestorDay[], sides: SidesByDay, dayBefore: KstDate | null): ForeignWeight | null {
  const known = rows.flatMap((row) => sides.get(row.day)?.foreignWeightBp ?? []);
  const last = known[known.length - 1];
  if (last === undefined) return null;
  const first = (dayBefore === null ? null : sides.get(dayBefore)?.foreignWeightBp) ?? known[0]!;
  return { pct: last / 100, changePct: (last - first) / 100 };
}

export function strongAmount(rows: readonly InvestorDay[], lines: readonly FlowLine[]): number {
  const sizes = rows.flatMap((row) => lines.map((line) => Math.abs(line.of(row)))).sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length * 0.85)] || 1;
}

export const amountOpacity = (value: number, strong: number): number => Math.round((0.55 + 0.45 * Math.min(1, Math.abs(value) / strong)) * 100) / 100;
