import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewTurnoverDay } from "../../api/generated/MarketOverviewTurnoverDay";
import { DAY_SECONDS } from "../../lib/kst";

export const FLOW_PERIODS = ["today", "20", "60"] as const satisfies readonly ("today" | MarketOverviewPeriod)[];
export type FlowPeriod = (typeof FLOW_PERIODS)[number];

export const FLOW_UNITS = ["day", "week"] as const;
export type FlowUnit = (typeof FLOW_UNITS)[number];

export const FLOW_PERIOD_LABEL: Record<FlowPeriod, string> = { today: "오늘", "20": "20일", "60": "60일" };
export const FLOW_UNIT_LABEL: Record<FlowUnit, string> = { day: "일", week: "주" };

const UNITS_OF_PERIOD: Record<FlowPeriod, readonly FlowUnit[]> = { today: ["day"], "20": ["day"], "60": ["day", "week"] };

export const canUseUnit = (period: FlowPeriod, unit: FlowUnit): boolean => UNITS_OF_PERIOD[period].includes(unit);

export const turnoverPeriodOf = (period: FlowPeriod): MarketOverviewPeriod => (period === "today" ? "20" : period);

const MONDAY_OFFSET_DAYS = 3;

const weekOf = (date: string): number => Math.floor((Date.parse(date) / 1000 / DAY_SECONDS + MONDAY_OFFSET_DAYS) / 7);

export function isLastOfUnit(dates: readonly string[], index: number, unit: FlowUnit): boolean {
  const next = dates[index + 1];
  return unit === "day" || next === undefined || weekOf(dates[index]!) !== weekOf(next);
}

export interface TurnoverBar {
  from: string;
  to: string;
  averageEok: number;
}

export const averageEok = (days: readonly MarketOverviewTurnoverDay[]): number =>
  days.length === 0 ? 0 : days.reduce((sum, day) => sum + day.tradeValueEok, 0) / days.length;

export function turnoverBars(received: readonly MarketOverviewTurnoverDay[], unit: FlowUnit, lastDayOpen: boolean): TurnoverBar[] {
  const startsItsUnit = received.length < 2 || isLastOfUnit(received.map((day) => day.date), received.length - 2, unit);
  const days = lastDayOpen && !startsItsUnit ? received.slice(0, -1) : received;
  const dates = days.map((day) => day.date);
  const bars: TurnoverBar[] = [];
  let start = 0;
  for (let index = 0; index < days.length; index += 1) {
    if (!isLastOfUnit(dates, index, unit)) continue;
    bars.push({ from: dates[start]!, to: dates[index]!, averageEok: averageEok(days.slice(start, index + 1)) });
    start = index + 1;
  }
  return bars;
}
