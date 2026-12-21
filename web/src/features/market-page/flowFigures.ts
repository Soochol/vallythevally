import type { Market } from "../../api/generated/Market";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import { formatKstClock } from "../../lib/time";
import { BASE_LINES, intradayValue, TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import { PERIOD_DAYS } from "./flowPeriod";

export type FigureKey = (typeof BASE_LINES)[number] | ToggleLine | "program" | "futuresForeign" | "futuresInstitution";
export type FlowFigures = Record<FigureKey, number | null>;

export interface DetailCoverage {
  readonly days: number;
  readonly total: number;
}

const FIGURE_KEYS: readonly FigureKey[] = [...BASE_LINES, ...TOGGLE_LINES, "program", "futuresForeign", "futuresInstitution"];

export const NO_FIGURES = Object.fromEntries(FIGURE_KEYS.map((key) => [key, null])) as FlowFigures;

const lastOf = (points: readonly MarketOverviewIntradayPoint[], read: (point: MarketOverviewIntradayPoint) => bigint | number | null | undefined): number | null => {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = read(points[index]!);
    if (value !== null && value !== undefined) return Number(value);
  }
  return null;
};

export function intradayFigures(points: readonly MarketOverviewIntradayPoint[], market: Market): FlowFigures {
  const ordered = points.toSorted((a, b) => a.at - b.at);
  const futuresShown = market === "kospi";
  return {
    ...NO_FIGURES,
    ...Object.fromEntries([...BASE_LINES, ...TOGGLE_LINES].map((key) => [key, lastOf(ordered, (point) => intradayValue(point, key))])),
    program: lastOf(ordered, (point) => point.programEok),
    futuresForeign: futuresShown ? lastOf(ordered, (point) => point.futuresForeignEok) : null,
    futuresInstitution: futuresShown ? lastOf(ordered, (point) => point.futuresInstitutionEok) : null,
  };
}

function sumInstitutionDetail(investors: readonly MarketOverviewInvestorDay[]): MarketInstitutionDetailEok | null {
  let financialInvestment = 0;
  let investmentTrust = 0;
  let pensionFund = 0;
  let privateFund = 0;
  let insurance = 0;
  let bank = 0;
  let otherFinancial = 0;
  let state = 0;
  let otherCorporation = 0;
  let count = 0;
  for (const day of investors) {
    const detail = day.institutionDetailEok;
    if (detail === undefined) continue;
    financialInvestment += detail.financialInvestment;
    investmentTrust += detail.investmentTrust;
    pensionFund += detail.pensionFund;
    privateFund += detail.privateFund;
    insurance += detail.insurance;
    bank += detail.bank;
    otherFinancial += detail.otherFinancial;
    state += detail.state;
    otherCorporation += detail.otherCorporation;
    count += 1;
  }
  return count === 0
    ? null
    : { financialInvestment, investmentTrust, pensionFund, privateFund, insurance, bank, otherFinancial, state, otherCorporation };
}

export function periodFigures(investors: readonly MarketOverviewInvestorDay[], program: readonly MarketOverviewProgramDay[] | null): FlowFigures {
  let foreign = 0;
  let institution = 0;
  let individual = 0;
  for (const day of investors) {
    foreign += Number(day.foreignEok);
    institution += Number(day.institutionEok);
    individual += Number(day.individualEok);
  }
  const detail = sumInstitutionDetail(investors);
  let programTotal = 0;
  let arbitrage = 0;
  let nonArbitrage = 0;
  const hasProgram = program !== null && program.length > 0;
  if (hasProgram) {
    for (const day of program) {
      programTotal += day.totalEok;
      arbitrage += day.arbitrageEok;
      nonArbitrage += day.nonArbitrageEok;
    }
  }
  return {
    ...NO_FIGURES,
    ...(detail ?? {}),
    foreign,
    institution,
    individual,
    program: hasProgram ? programTotal : null,
    arbitrage: hasProgram ? arbitrage : null,
    nonArbitrage: hasProgram ? nonArbitrage : null,
  };
}

export function periodDetailCoverage(investors: readonly MarketOverviewInvestorDay[], period: MarketOverviewPeriod): DetailCoverage | null {
  const days = investors.filter((day) => day.institutionDetailEok !== undefined).length;
  const total = PERIOD_DAYS[period];
  return days > 0 && days < total ? { days, total } : null;
}

export function latestIntradayAt(points: readonly MarketOverviewIntradayPoint[]): number | null {
  let latestAt: number | null = null;
  for (const point of points) {
    const hasSpot =
      BASE_LINES.some((key) => intradayValue(point, key) !== null) ||
      TOGGLE_LINES.some((key) => intradayValue(point, key) !== null);
    if (!hasSpot) continue;
    if (latestAt === null || point.at > latestAt) latestAt = point.at;
  }
  return latestAt;
}

export function latestIntradayClock(points: readonly MarketOverviewIntradayPoint[]): string | null {
  const latestAt = latestIntradayAt(points);
  return latestAt === null ? null : formatKstClock(latestAt);
}
