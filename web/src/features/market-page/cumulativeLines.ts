import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewCreditDay } from "../../api/generated/MarketOverviewCreditDay";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import { kstIsoDate } from "../../lib/kst";
import { formatKstClock } from "../../lib/time";
import { crossesYear, isLastOfUnit, type FlowUnit } from "./flowPeriod";

export const SUBJECTS = ["individual", "foreign", "institution", "program"] as const;
export type Subject = (typeof SUBJECTS)[number];

export const SUBJECT_LABEL: Record<Subject, string> = { individual: "개인", foreign: "외국인", institution: "기관", program: "프로그램" };

export const LINE_KEYS = ["foreign", "institution", "individual", "program", "futuresForeign", "credit"] as const;
export type LineKey = (typeof LINE_KEYS)[number];

export const LINE_LABEL: Record<LineKey, string> = { ...SUBJECT_LABEL, futuresForeign: "선물 외국인", credit: "신용융자" };

const INTRADAY_FIELD = {
  individual: "individualEok",
  foreign: "foreignEok",
  institution: "institutionEok",
  program: "programEok",
  futuresForeign: "futuresForeignEok",
} as const satisfies Record<Exclude<LineKey, "credit">, keyof MarketOverviewIntradayPoint>;

const SESSION_OPEN_SECONDS = 9 * 3_600;
const SESSION_CLOSE_SECONDS = 15.5 * 3_600;

export interface PlotPoint {
  at: number;
  value: number;
}

export interface AxisMark {
  at: number;
  label: string;
}

export interface FlowChart {
  from: number;
  to: number;
  stops: readonly AxisMark[];
  series: Record<LineKey, readonly (readonly PlotPoint[])[]>;
  levels: readonly PlotPoint[];
  markLabel: (at: number) => string;
}

export interface PlotRange {
  from: number;
  to: number;
  min: number;
  max: number;
}

export interface Frame {
  width: number;
  height: number;
}

const byLine = <T>(valueOf: (key: LineKey) => T): Record<LineKey, T> =>
  Object.fromEntries(LINE_KEYS.map((key) => [key, valueOf(key)])) as Record<LineKey, T>;

function segmentsOf(points: readonly { at: number; value: number | null }[]): PlotPoint[][] {
  const segments: PlotPoint[][] = [];
  let segment: PlotPoint[] = [];
  for (const { at, value } of points) {
    if (value !== null) {
      segment.push({ at, value });
      continue;
    }
    if (segment.length > 0) segments.push(segment);
    segment = [];
  }
  if (segment.length > 0) segments.push(segment);
  return segments;
}

const intradayValue = (point: MarketOverviewIntradayPoint, key: LineKey): number | null => {
  if (key === "credit") return null;
  const raw = point[INTRADAY_FIELD[key]];
  return raw === null || raw === undefined ? null : Number(raw);
};

export function intradayChart(day: KstDate, points: readonly MarketOverviewIntradayPoint[], minuteBars: readonly Bar[]): FlowChart | null {
  const ordered = points.toSorted((a, b) => a.at - b.at);
  const series = byLine((key) => segmentsOf(ordered.map((point) => ({ at: point.at, value: intradayValue(point, key) }))));
  if (LINE_KEYS.every((key) => series[key].length === 0)) return null;
  const dayStart = Date.parse(`${day}T00:00:00+09:00`) / 1000;
  const [from, to] = [dayStart + SESSION_OPEN_SECONDS, dayStart + SESSION_CLOSE_SECONDS];
  return {
    from,
    to,
    stops: ordered.map(({ at }) => ({ at, label: formatKstClock(at) })),
    series,
    levels: minuteBars.filter((bar) => bar.t >= from && bar.t <= to).map((bar) => ({ at: bar.t, value: bar.c })),
    markLabel: formatKstClock,
  };
}

const dotted = (date: string): string => date.replaceAll("-", ".");

function runningTotals(dates: readonly string[], netByDate: ReadonlyMap<string, number>): { at: number; value: number | null }[] {
  let total = 0;
  return [
    { at: 0, value: 0 },
    ...dates.map((date, index) => {
      const net = netByDate.get(date);
      total += net ?? 0;
      return { at: index + 1, value: net === undefined ? null : total };
    }),
  ];
}

export function periodChart(
  investors: readonly MarketOverviewInvestorDay[],
  program: readonly MarketOverviewProgramDay[] | null,
  dayBars: readonly Bar[],
  unit: FlowUnit,
): FlowChart | null {
  if (investors.length === 0) return null;
  const dates = investors.map((day) => day.date);
  const closeByDate = new Map(dayBars.map((bar) => [kstIsoDate(bar.t), bar.c]));
  const dateBefore = [...closeByDate.keys()].filter((date) => date < dates[0]!).toSorted().at(-1);
  const axis = [dateBefore ?? null, ...dates];
  const kept = new Set(axis.flatMap((_, at) => (at === 0 || isLastOfUnit(dates, at - 1, unit) ? [at] : [])));
  const lineOf = (netByDate: ReadonlyMap<string, number>) => segmentsOf(runningTotals(dates, netByDate).filter(({ at }) => kept.has(at)));
  const investorLine = (netOf: (day: MarketOverviewInvestorDay) => bigint) => lineOf(new Map(investors.map((day) => [day.date, Number(netOf(day))])));
  const labelAt = (at: number): string => axis[at] ?? dates[0]!;
  const dayStart = crossesYear(labelAt(0), dates.at(-1)!) ? 2 : 5;
  return {
    from: 0,
    to: dates.length,
    stops: [...kept].map((at) => ({ at, label: at === 0 && dateBefore === undefined ? "시작" : dotted(labelAt(at)) })),
    series: {
      foreign: investorLine((day) => day.foreignEok),
      institution: investorLine((day) => day.institutionEok),
      individual: investorLine((day) => day.individualEok),
      program: program === null || program.length === 0 ? [] : lineOf(new Map(program.map((day) => [day.date, day.totalEok]))),
      futuresForeign: [],
      credit: [],
    },
    levels: axis.flatMap((date, at) => {
      const close = date === null ? undefined : closeByDate.get(date);
      return close === undefined || !kept.has(at) ? [] : [{ at, value: close }];
    }),
    markLabel: (at) => dotted(labelAt(at).slice(dayStart)),
  };
}

export function creditChart(days: readonly MarketOverviewCreditDay[], dayBars: readonly Bar[], unit: FlowUnit): FlowChart | null {
  const ordered = days.toSorted((a, b) => a.date.localeCompare(b.date));
  const base = ordered[0];
  if (base === undefined) return null;
  const shown = ordered.length > 1 ? ordered.slice(1) : ordered;
  const dates = shown.map((day) => day.date);
  const axis = [base.date, ...dates];
  const kept = new Set(axis.flatMap((_, at) => (at === 0 || isLastOfUnit(dates, at - 1, unit) ? [at] : [])));
  const changes = [{ at: 0, value: 0 }, ...shown.map((day, index) => ({ at: index + 1, value: day.balanceEok - base.balanceEok }))];
  const closeByDate = new Map(dayBars.map((bar) => [kstIsoDate(bar.t), bar.c]));
  const empty = byLine((): PlotPoint[][] => []);
  const dayStart = crossesYear(base.date, dates.at(-1)!) ? 2 : 5;
  return {
    from: 0,
    to: dates.length,
    stops: [...kept].map((at) => ({ at, label: dotted(axis[at]!) })),
    series: { ...empty, credit: segmentsOf(changes.filter(({ at }) => kept.has(at))) },
    levels: axis.flatMap((date, at) => {
      const close = closeByDate.get(date);
      return close === undefined || !kept.has(at) ? [] : [{ at, value: close }];
    }),
    markLabel: (at) => dotted(axis[at]!.slice(dayStart)),
  };
}

export const presentKeys = (chart: FlowChart): LineKey[] => LINE_KEYS.filter((key) => chart.series[key].length > 0);

export function linesRange(chart: FlowChart, shown: readonly LineKey[]): PlotRange {
  const points = shown.flatMap((key) => chart.series[key].flat());
  return points.reduce<PlotRange>(
    (range, { at, value }) => ({ from: Math.min(range.from, at), to: Math.max(range.to, at), min: Math.min(range.min, value), max: Math.max(range.max, value) }),
    { from: chart.from, to: chart.to, min: 0, max: 0 },
  );
}

export function levelsRange(chart: FlowChart, { from, to }: PlotRange, including: readonly number[] = []): PlotRange {
  const values = chart.levels.length === 0 ? [] : [...chart.levels.map((point) => point.value), ...including];
  return {
    from,
    to,
    min: values.reduce((low, value) => Math.min(low, value), Number.POSITIVE_INFINITY),
    max: values.reduce((high, value) => Math.max(high, value), Number.NEGATIVE_INFINITY),
  };
}

export const xFraction = (range: PlotRange, at: number): number => (at - range.from) / Math.max(range.to - range.from, 1);

export const yFraction = (range: PlotRange, value: number): number => (range.max === range.min ? 0.5 : 1 - (value - range.min) / (range.max - range.min));

const coordinates = ({ at, value }: PlotPoint, range: PlotRange, frame: Frame): string =>
  `${(xFraction(range, at) * frame.width).toFixed(1)} ${(yFraction(range, value) * frame.height).toFixed(1)}`;

export function linePath(segments: readonly (readonly PlotPoint[])[], range: PlotRange, frame: Frame): string {
  return segments
    .map((segment) => (segment.length === 1 ? [segment[0]!, segment[0]!] : segment).map((point, index) => `${index === 0 ? "M" : "L"}${coordinates(point, range, frame)}`).join(" "))
    .join(" ");
}

export function dotsPath(segments: readonly (readonly PlotPoint[])[], range: PlotRange, frame: Frame): string {
  return segments.flat().map((point) => `M${coordinates(point, range, frame)}h0`).join(" ");
}

export function nearestStop(chart: FlowChart, at: number): AxisMark {
  return chart.stops.reduce((best, stop) => (Math.abs(stop.at - at) < Math.abs(best.at - at) ? stop : best));
}

export const valueAt = (chart: FlowChart, key: LineKey, at: number): number | null => chart.series[key].flat().find((point) => point.at === at)?.value ?? null;

export const levelAt = (chart: FlowChart, at: number): number | null => chart.levels.findLast((point) => point.at <= at)?.value ?? null;

export const lastValue = (chart: FlowChart, key: LineKey): number | null => chart.series[key].at(-1)?.at(-1)?.value ?? null;
