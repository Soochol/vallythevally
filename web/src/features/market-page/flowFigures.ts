import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import { BASE_LINES, intradayValue, TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import type { FlowPeriod } from "./flowPeriod";

export type FigureKey = (typeof BASE_LINES)[number] | ToggleLine | "program" | "futuresForeign" | "futuresInstitution";
export type FlowFigures = Record<FigureKey, number | null>;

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

export function periodFigures(investors: readonly MarketOverviewInvestorDay[], program: readonly MarketOverviewProgramDay[] | null): FlowFigures {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  return {
    ...NO_FIGURES,
    foreign: sum(investors.map((day) => Number(day.foreignEok))),
    institution: sum(investors.map((day) => Number(day.institutionEok))),
    individual: sum(investors.map((day) => Number(day.individualEok))),
    program: program === null ? null : sum(program.map((day) => day.totalEok)),
  };
}

export const isToday = (period: FlowPeriod): period is "today" => period === "today";
