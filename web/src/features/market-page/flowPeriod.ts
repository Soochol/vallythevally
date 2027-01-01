import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewTurnoverDay } from "../../api/generated/MarketOverviewTurnoverDay";
import { DAY_SECONDS, kstIsoDate } from "../../lib/kst";

export const FLOW_PERIODS = ["today", "5", "10", "20", "60", "120", "1y", "3y", "5y"] as const satisfies readonly ("today" | MarketOverviewPeriod)[];
export type FlowPeriod = (typeof FLOW_PERIODS)[number];

export const FLOW_UNITS = ["day", "week", "month"] as const;
export type FlowUnit = (typeof FLOW_UNITS)[number];

export const PERIOD_LABEL: Record<"today" | MarketOverviewPeriod, string> = {
  today: "오늘",
  "5": "5일",
  "10": "10일",
  "20": "20일",
  "60": "60일",
  "120": "120일",
  "1y": "1년",
  "3y": "3년",
  "5y": "5년",
};
export const FLOW_UNIT_LABEL: Record<FlowUnit, string> = { day: "일", week: "주", month: "월" };

export const PERIOD_DAYS: Record<MarketOverviewPeriod, number> = { "5": 5, "10": 10, "20": 20, "60": 60, "120": 120, "1y": 250, "3y": 750, "5y": 1250 };

const FULL_PERIOD_SHARE = 0.95;

export const isShortOf = (period: "today" | MarketOverviewPeriod, receivedDays: number | null): receivedDays is number =>
  period !== "today" && receivedDays !== null && receivedDays > 0 && receivedDays < PERIOD_DAYS[period] * FULL_PERIOD_SHARE;

export const receivedPeriodLabel = (period: "today" | MarketOverviewPeriod, receivedDays: number | null): string => (isShortOf(period, receivedDays) ? `${receivedDays}일` : PERIOD_LABEL[period]);

const INDEX_DAYS_MARGIN = 10;

export const indexDaysOf = (period: MarketOverviewPeriod, atLeast: number): number => Math.max(atLeast, PERIOD_DAYS[period] + INDEX_DAYS_MARGIN);

const UNITS_OF_PERIOD: Record<FlowPeriod, readonly [FlowUnit, ...FlowUnit[]]> = {
  today: ["day"],
  "5": ["day"],
  "10": ["day"],
  "20": ["day"],
  "60": ["day", "week"],
  "120": ["day", "week"],
  "1y": ["day", "week", "month"],
  "3y": ["week", "month"],
  "5y": ["week", "month"],
};

export const canUseUnit = (period: FlowPeriod, unit: FlowUnit): boolean => UNITS_OF_PERIOD[period].includes(unit);

export const defaultUnitOf = (period: FlowPeriod): FlowUnit => UNITS_OF_PERIOD[period][0];

export const turnoverPeriodOf = (period: FlowPeriod): MarketOverviewPeriod => (period === "today" ? "20" : period);

export const crossesYear = (first: string, last: string): boolean => first.slice(0, 4) !== last.slice(0, 4);

const MONDAY_OFFSET_DAYS = 3;

const weekOf = (date: string): number => Math.floor((Date.parse(date) / 1000 / DAY_SECONDS + MONDAY_OFFSET_DAYS) / 7);

const BUCKET_OF: Record<FlowUnit, (date: string) => string | number> = { day: (date) => date, week: weekOf, month: (date) => date.slice(0, 7) };

export function isLastOfUnit(dates: readonly string[], index: number, unit: FlowUnit): boolean {
  const next = dates[index + 1];
  return next === undefined || BUCKET_OF[unit](dates[index]!) !== BUCKET_OF[unit](next);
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

export interface IndexClose {
  readonly date: KstDate;
  readonly close: number;
}

export function indexClosesOf(bars: readonly Bar[], current: Bar | null): readonly IndexClose[] {
  const last = bars.at(-1);
  const all = current !== null && (last === undefined || current.t > last.t) ? [...bars, current] : bars;
  return all.map((bar) => ({ date: kstIsoDate(bar.t), close: bar.c }));
}

export function indexRateOver({ from, to }: TurnoverBar, closes: readonly IndexClose[]): number | null {
  const end = closes.findLast(({ date }) => date <= to);
  const before = closes.findLast(({ date }) => date < from);
  if (end === undefined || before === undefined || end.date < from) return null;
  return (end.close / before.close - 1) * 100;
}
