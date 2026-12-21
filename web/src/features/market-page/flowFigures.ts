import type { Market } from "../../api/generated/Market";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import { BASE_LINES, INSTITUTION_DETAIL_LINES, intradayValue, TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import { PERIOD_DAYS, type FlowPeriod } from "./flowPeriod";

export type FigureKey = (typeof BASE_LINES)[number] | ToggleLine | "program" | "futuresForeign" | "futuresInstitution";
export type FlowFigures = Record<FigureKey, number | null>;

export interface DetailCoverage {
  readonly days: number;
  readonly total: number;
}

const FIGURE_KEYS: readonly FigureKey[] = [...BASE_LINES, ...TOGGLE_LINES, "program", "futuresForeign", "futuresInstitution"];
const DETAIL_KEYS: readonly (keyof MarketInstitutionDetailEok)[] = [...INSTITUTION_DETAIL_LINES, "otherCorporation"];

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

export function periodFigures(investors: readonly MarketOverviewInvestorDay[], program: readonly MarketOverviewProgramDay[] | null): FlowFigures {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const detailDays = investors.flatMap((day) => (day.institutionDetailEok === undefined ? [] : [day.institutionDetailEok]));
  const detailTotals =
    detailDays.length === 0
      ? {}
      : Object.fromEntries(DETAIL_KEYS.map((key) => [key, sum(detailDays.map((detail) => detail[key]))]));
  const hasProgram = program !== null && program.length > 0;
  return {
    ...NO_FIGURES,
    ...detailTotals,
    foreign: sum(investors.map((day) => Number(day.foreignEok))),
    institution: sum(investors.map((day) => Number(day.institutionEok))),
    individual: sum(investors.map((day) => Number(day.individualEok))),
    program: program === null ? null : sum(program.map((day) => day.totalEok)),
    arbitrage: hasProgram ? sum(program.map((day) => day.arbitrageEok)) : null,
    nonArbitrage: hasProgram ? sum(program.map((day) => day.nonArbitrageEok)) : null,
  };
}

export function periodDetailCoverage(investors: readonly MarketOverviewInvestorDay[], period: MarketOverviewPeriod): DetailCoverage | null {
  const days = investors.filter((day) => day.institutionDetailEok !== undefined).length;
  const total = PERIOD_DAYS[period];
  return days > 0 && days < total ? { days, total } : null;
}

export const isToday = (period: FlowPeriod): period is "today" => period === "today";
