import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewCreditDay } from "../../api/generated/MarketOverviewCreditDay";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewFuturesNight } from "../../api/generated/MarketOverviewFuturesNight";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import {
  computeFoldedTimeTicks,
  computeTimeDomain,
  computeTimeScale,
  computeTimeTicks,
  formatMinuteClock,
  formatWrappedMinuteClock,
  FUTURES_DAY_END,
  FUTURES_DAY_START,
  FUTURES_NIGHT_END,
  FUTURES_NIGHT_START,
  FUTURES_TALLY_END_SEC,
  REGULAR_END,
  REGULAR_START,
  type NumericRange,
} from "../../lib/intradayTimeAxis";
import { kstIsoDate } from "../../lib/kst";
import { formatKstClock } from "../../lib/time";
import { crossesYear, isLastOfUnit, type FlowUnit } from "./flowPeriod";
import { FUTURES_NIGHT_MAX_GAP_SEC } from "./futuresModel";

export const SUBJECTS = ["individual", "foreign", "institution", "program"] as const;
export type Subject = (typeof SUBJECTS)[number];

export const SUBJECT_LABEL: Record<Subject, string> = { individual: "개인", foreign: "외국인", institution: "기관", program: "프로그램" };

export const BASE_LINES = ["foreign", "institution", "individual"] as const;
export const INSTITUTION_DETAIL_LINES = ["financialInvestment", "investmentTrust", "pensionFund", "privateFund", "insurance", "bank", "otherFinancial", "state"] as const;
export const OTHER_LINES = ["otherCorporation", "arbitrage", "nonArbitrage"] as const;
export const TOGGLE_LINES = [...INSTITUTION_DETAIL_LINES, ...OTHER_LINES] as const;
export const LINE_KEYS = [...BASE_LINES, ...TOGGLE_LINES, "credit"] as const;
export type LineKey = (typeof LINE_KEYS)[number];
export type ToggleLine = (typeof TOGGLE_LINES)[number];

export const LINE_LABEL: Record<LineKey, string> = {
  foreign: "외국인",
  institution: "기관계",
  individual: "개인",
  financialInvestment: "금융투자",
  investmentTrust: "투신",
  pensionFund: "연기금등",
  privateFund: "사모펀드",
  insurance: "보험",
  bank: "은행",
  otherFinancial: "기타금융",
  state: "국가",
  otherCorporation: "기타법인",
  arbitrage: "차익",
  nonArbitrage: "비차익",
  credit: "신용융자",
};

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

export type FlowXAxis =
  | {
      readonly kind: "intraday";
      readonly dayStart: number;
      readonly latestAt: number;
      readonly lastStopAt: number;
      readonly sessionWindow: NumericRange;
      readonly anchors?: readonly number[];
      readonly wrapClock?: boolean;
    }
  | { readonly kind: "linear" };

export interface PlotFoldBand {
  readonly x: number;
  readonly width: number;
  readonly markX: number;
}

export interface PlotXTick {
  readonly key: number;
  readonly label: string;
  readonly x: number;
}

export interface PlotXRange {
  readonly from: number;
  readonly to: number;
}

export type PlotXProjection =
  | {
      readonly kind: "intraday";
      readonly width: number;
      readonly fold: PlotFoldBand | null;
      readonly shownRight: number;
      readonly ticks: readonly PlotXTick[];
      xOf(at: number): number;
      atOf(x: number): number | null;
    }
  | {
      readonly kind: "linear";
      readonly width: number;
      readonly fold: null;
      readonly shownRight: number;
      readonly labels: readonly string[];
      xOf(at: number): number;
      atOf(x: number): number;
    };

export interface FlowChart {
  from: number;
  to: number;
  xAxis: FlowXAxis;
  stops: readonly AxisMark[];
  series: Record<LineKey, readonly (readonly PlotPoint[])[]>;
  levels: readonly PlotPoint[];
  levelSegments?: readonly (readonly PlotPoint[])[];
  contracts?: Readonly<Partial<Record<LineKey, ReadonlyMap<number, number>>>>;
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

function intradayRaw(point: MarketOverviewIntradayPoint, key: Exclude<LineKey, "credit">): bigint | number | null | undefined {
  switch (key) {
    case "foreign":
      return point.foreignEok;
    case "institution":
      return point.institutionEok;
    case "individual":
      return point.individualEok;
    case "arbitrage":
      return point.programArbitrageEok;
    case "nonArbitrage":
      return point.programNonArbitrageEok;
    default:
      return point.institutionDetailEok?.[key];
  }
}

export const intradayValue = (point: MarketOverviewIntradayPoint, key: LineKey): number | null => {
  if (key === "credit") return null;
  const raw = intradayRaw(point, key);
  return raw === null || raw === undefined ? null : Number(raw);
};

export function intradayChart(day: KstDate, points: readonly MarketOverviewIntradayPoint[], minuteBars: readonly Bar[]): FlowChart | null {
  const ordered = points.toSorted((a, b) => a.at - b.at);
  const plottedPoints = ordered.filter((point) => LINE_KEYS.some((key) => intradayValue(point, key) !== null));
  const lastStop = plottedPoints.at(-1);
  if (lastStop === undefined) return null;
  const series = byLine((key) => segmentsOf(ordered.map((point) => ({ at: point.at, value: intradayValue(point, key) }))));
  const dayStart = Date.parse(`${day}T00:00:00+09:00`) / 1000;
  const [from, to] = [dayStart + SESSION_OPEN_SECONDS, dayStart + SESSION_CLOSE_SECONDS];
  const levels = minuteBars.filter((bar) => bar.t >= from && bar.t <= to).map((bar) => ({ at: bar.t, value: bar.c }));
  const lastStopAt = lastStop.at;
  const latestAt = Math.max(lastStopAt, levels.at(-1)?.at ?? lastStopAt);
  return {
    from,
    to,
    xAxis: {
      kind: "intraday",
      dayStart,
      latestAt,
      lastStopAt,
      sessionWindow: { min: REGULAR_START, max: REGULAR_END },
    },
    stops: plottedPoints.map(({ at }) => ({ at, label: formatKstClock(at) })),
    series,
    levels,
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

export function periodChart(investors: readonly MarketOverviewInvestorDay[], dayBars: readonly Bar[], unit: FlowUnit): FlowChart | null {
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
    xAxis: { kind: "linear" },
    stops: [...kept].map((at) => ({ at, label: at === 0 && dateBefore === undefined ? "시작" : dotted(labelAt(at)) })),
    series: {
      ...byLine((): PlotPoint[][] => []),
      foreign: investorLine((day) => day.foreignEok),
      institution: investorLine((day) => day.institutionEok),
      individual: investorLine((day) => day.individualEok),
    },
    levels: axis.flatMap((date, at) => {
      const close = date === null ? undefined : closeByDate.get(date);
      return close === undefined || !kept.has(at) ? [] : [{ at, value: close }];
    }),
    markLabel: (at) => dotted(labelAt(at).slice(dayStart)),
  };
}

interface ClampedFuturesSample {
  readonly at: number;
  foreign: number | null;
  institution: number | null;
  individual: number | null;
  foreignContracts: number | null;
  institutionContracts: number | null;
  individualContracts: number | null;
}

export function futuresIntradayChart(day: KstDate, points: readonly MarketOverviewIntradayPoint[]): FlowChart | null {
  const ordered = points.toSorted((a, b) => a.at - b.at);
  const dayStart = Date.parse(`${day}T00:00:00+09:00`) / 1000;
  const from = dayStart + FUTURES_DAY_START * 60;
  const to = dayStart + FUTURES_DAY_END * 60;
  const tallyEnd = dayStart + FUTURES_TALLY_END_SEC;

  const levels: PlotPoint[] = [];
  const flowByAt = new Map<number, ClampedFuturesSample>();

  for (const point of ordered) {
    if (point.futuresPrice !== undefined && point.at >= from && point.at <= to) {
      levels.push({ at: point.at, value: point.futuresPrice });
    }
    const hasFlow =
      point.futuresForeignEok !== undefined ||
      point.futuresInstitutionEok !== undefined ||
      point.futuresIndividualEok !== undefined;
    if (!hasFlow || point.at < from || point.at > tallyEnd) continue;
    const clampedAt = Math.min(point.at, to);
    const existing = flowByAt.get(clampedAt);
    if (existing === undefined) {
      flowByAt.set(clampedAt, {
        at: clampedAt,
        foreign: point.futuresForeignEok ?? null,
        institution: point.futuresInstitutionEok ?? null,
        individual: point.futuresIndividualEok ?? null,
        foreignContracts: point.futuresForeignContracts ?? null,
        institutionContracts: point.futuresInstitutionContracts ?? null,
        individualContracts: point.futuresIndividualContracts ?? null,
      });
    } else {
      if (point.futuresForeignEok !== undefined) existing.foreign = point.futuresForeignEok;
      if (point.futuresInstitutionEok !== undefined) existing.institution = point.futuresInstitutionEok;
      if (point.futuresIndividualEok !== undefined) existing.individual = point.futuresIndividualEok;
      if (point.futuresForeignContracts !== undefined) existing.foreignContracts = point.futuresForeignContracts;
      if (point.futuresInstitutionContracts !== undefined) existing.institutionContracts = point.futuresInstitutionContracts;
      if (point.futuresIndividualContracts !== undefined) existing.individualContracts = point.futuresIndividualContracts;
    }
  }

  const flowSamples = [...flowByAt.values()].toSorted((a, b) => a.at - b.at);
  const stopTimes = [...new Set([...flowSamples.map((sample) => sample.at), ...levels.map((level) => level.at)])].toSorted(
    (a, b) => a - b,
  );
  const lastStopAt = stopTimes.at(-1);
  if (lastStopAt === undefined) return null;

  const foreignContracts = new Map<number, number>();
  const institutionContracts = new Map<number, number>();
  const individualContracts = new Map<number, number>();
  for (const sample of flowSamples) {
    if (sample.foreignContracts !== null) foreignContracts.set(sample.at, sample.foreignContracts);
    if (sample.institutionContracts !== null) institutionContracts.set(sample.at, sample.institutionContracts);
    if (sample.individualContracts !== null) individualContracts.set(sample.at, sample.individualContracts);
  }

  const empty = byLine((): PlotPoint[][] => []);
  return {
    from,
    to,
    xAxis: {
      kind: "intraday",
      dayStart,
      latestAt: lastStopAt,
      lastStopAt,
      sessionWindow: { min: FUTURES_DAY_START, max: FUTURES_DAY_END },
    },
    stops: stopTimes.map((at) => ({ at, label: formatKstClock(at) })),
    series: {
      ...empty,
      foreign: segmentsOf(flowSamples.map((sample) => ({ at: sample.at, value: sample.foreign }))),
      institution: segmentsOf(flowSamples.map((sample) => ({ at: sample.at, value: sample.institution }))),
      individual: segmentsOf(flowSamples.map((sample) => ({ at: sample.at, value: sample.individual }))),
    },
    levels,
    contracts: {
      foreign: foreignContracts,
      institution: institutionContracts,
      individual: individualContracts,
    },
    markLabel: formatKstClock,
  };
}

function splitByGap(points: readonly PlotPoint[], maxGapSec: number): PlotPoint[][] {
  const segments: PlotPoint[][] = [];
  let current: PlotPoint[] = [];
  for (const point of points) {
    const prev = current.at(-1);
    if (prev !== undefined && point.at - prev.at > maxGapSec) {
      segments.push(current);
      current = [point];
    } else {
      current.push(point);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export function futuresNightChart(night: MarketOverviewFuturesNight): FlowChart | null {
  const dayStart = Date.parse(`${night.sessionDay}T00:00:00+09:00`) / 1000;
  const from = dayStart + FUTURES_NIGHT_START * 60;
  const to = dayStart + FUTURES_NIGHT_END * 60;
  const levels = night.points
    .filter((point) => point.at >= from && point.at <= to)
    .toSorted((a, b) => a.at - b.at)
    .map((point) => ({ at: point.at, value: point.price }));
  const lastLevel = levels.at(-1);
  if (lastLevel === undefined) return null;
  const levelSegments = splitByGap(levels, FUTURES_NIGHT_MAX_GAP_SEC);
  return {
    from,
    to,
    xAxis: {
      kind: "intraday",
      dayStart,
      latestAt: lastLevel.at,
      lastStopAt: lastLevel.at,
      sessionWindow: { min: FUTURES_NIGHT_START, max: FUTURES_NIGHT_END },
      anchors: [FUTURES_NIGHT_START, 24 * 60, FUTURES_NIGHT_END],
      wrapClock: true,
    },
    stops: levels.map(({ at }) => ({ at, label: formatKstClock(at) })),
    series: byLine((): PlotPoint[][] => []),
    levels,
    levelSegments,
    markLabel: formatKstClock,
  };
}

export function futuresPeriodChart(days: readonly MarketOverviewFuturesDay[]): FlowChart | null {
  if (days.length === 0) return null;
  const ordered = days.toSorted((a, b) => a.date.localeCompare(b.date));
  const dates = ordered.map((day) => day.date);
  const lineOf = (netOf: (day: MarketOverviewFuturesDay) => number) =>
    segmentsOf(runningTotals(dates, new Map(ordered.map((day) => [day.date, netOf(day)]))));
  const cumulativeContracts = (read: (day: MarketOverviewFuturesDay) => number | undefined): Map<number, number> => {
    const netByDate = new Map<string, number>();
    for (const day of ordered) {
      const value = read(day);
      if (value === undefined) return new Map();
      netByDate.set(day.date, value);
    }
    return new Map(runningTotals(dates, netByDate).flatMap(({ at, value }) => (value === null ? [] : [[at, value] as const])));
  };
  const labelAt = (at: number): string => (at === 0 ? dates[0]! : dates[at - 1]!);
  const sliceStart = crossesYear(dates[0]!, dates.at(-1)!) ? 2 : 5;
  const empty = byLine((): PlotPoint[][] => []);
  return {
    from: 0,
    to: dates.length,
    xAxis: { kind: "linear" },
    stops: [
      { at: 0, label: "시작" },
      ...dates.map((date, index) => ({ at: index + 1, label: dotted(date) })),
    ],
    series: {
      ...empty,
      foreign: lineOf((day) => day.foreignEok),
      institution: lineOf((day) => day.institutionEok),
      individual: lineOf((day) => day.individualEok),
    },
    levels: [],
    contracts: {
      foreign: cumulativeContracts((day) => day.foreignContracts),
      institution: cumulativeContracts((day) => day.institutionContracts),
      individual: cumulativeContracts((day) => day.individualContracts),
    },
    markLabel: (at) => dotted(labelAt(at).slice(sliceStart)),
  };
}

export function creditChart(days: readonly MarketOverviewCreditDay[], unit: FlowUnit): FlowChart | null {
  const ordered = days.toSorted((a, b) => a.date.localeCompare(b.date));
  const base = ordered[0];
  if (base === undefined) return null;
  const shown = ordered.length > 1 ? ordered.slice(1) : ordered;
  const dates = shown.map((day) => day.date);
  const axis = [base.date, ...dates];
  const kept = new Set(axis.flatMap((_, at) => (at === 0 || isLastOfUnit(dates, at - 1, unit) ? [at] : [])));
  const changes = [{ at: 0, value: 0 }, ...shown.map((day, index) => ({ at: index + 1, value: day.balanceEok - base.balanceEok }))];
  const empty = byLine((): PlotPoint[][] => []);
  const dayStart = crossesYear(base.date, dates.at(-1)!) ? 2 : 5;
  return {
    from: 0,
    to: dates.length,
    xAxis: { kind: "linear" },
    stops: [...kept].map((at) => ({ at, label: dotted(axis[at]!) })),
    series: { ...empty, credit: segmentsOf(changes.filter(({ at }) => kept.has(at))) },
    levels: [],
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

export const xFraction = (range: PlotXRange, at: number): number => (at - range.from) / Math.max(range.to - range.from, 1);

export const yFraction = (range: PlotRange, value: number): number => (range.max === range.min ? 0.5 : 1 - (value - range.min) / (range.max - range.min));

export function buildPlotXProjection(chart: FlowChart, xRange: PlotXRange, width: number): PlotXProjection {
  const plotWidth = Math.max(1, width);
  switch (chart.xAxis.kind) {
    case "intraday": {
      const { dayStart, latestAt, lastStopAt, sessionWindow, anchors, wrapClock } = chart.xAxis;
      const latestMinute = (latestAt - dayStart) / 60;
      const lastStopMinute = (lastStopAt - dayStart) / 60;
      const domain = computeTimeDomain(
        [
          Math.floor((xRange.from - dayStart) / 60),
          Math.ceil((xRange.to - dayStart) / 60),
          latestMinute,
        ],
        sessionWindow,
      );
      const scale = computeTimeScale(domain, latestMinute, 0, plotWidth, plotWidth);
      const fold: PlotFoldBand | null =
        scale.fold === null ? null : { x: scale.fold.x, width: plotWidth - scale.fold.x, markX: scale.fold.markX };
      const shownRight = scale.fold === null ? plotWidth : scale.fold.x;
      const rawTicks =
        scale.fold === null
          ? computeTimeTicks(domain, 0, plotWidth, plotWidth, anchors ?? [domain.min, 12 * 60, domain.max])
          : computeFoldedTimeTicks(scale, scale.fold, plotWidth, plotWidth);
      const formatTick = wrapClock ? formatWrappedMinuteClock : formatMinuteClock;
      return {
        kind: "intraday",
        width: plotWidth,
        fold,
        shownRight,
        ticks: rawTicks.map((tick) => ({ key: tick.minute, label: formatTick(tick.minute), x: tick.labelX })),
        xOf: (at) => scale.xOf((at - dayStart) / 60),
        atOf: (x) => {
          if (x < 0 || x > shownRight) return null;
          const minute = scale.minuteAt(x);
          if (Math.round(minute) > lastStopMinute) return null;
          return dayStart + minute * 60;
        },
      };
    }
    case "linear": {
      const xOf = (at: number) => xFraction(xRange, at) * plotWidth;
      const middle = Math.round((xRange.from + xRange.to) / 2);
      return {
        kind: "linear",
        width: plotWidth,
        fold: null,
        shownRight: plotWidth,
        labels: [xRange.from, middle, xRange.to].map((at) => chart.markLabel(at)),
        xOf,
        atOf: (x) => xRange.from + Math.min(1, Math.max(0, x / plotWidth)) * (xRange.to - xRange.from),
      };
    }
    default: {
      const _exhaustive: never = chart.xAxis;
      return _exhaustive;
    }
  }
}

const projectedCoordinates = ({ at, value }: PlotPoint, range: PlotRange, height: number, xOf: (at: number) => number): string =>
  `${xOf(at).toFixed(1)} ${(yFraction(range, value) * height).toFixed(1)}`;

export function projectedLinePath(
  segments: readonly (readonly PlotPoint[])[],
  range: PlotRange,
  height: number,
  xOf: (at: number) => number,
): string {
  return segments
    .map((segment) =>
      (segment.length === 1 ? [segment[0]!, segment[0]!] : segment)
        .map((point, index) => `${index === 0 ? "M" : "L"}${projectedCoordinates(point, range, height, xOf)}`)
        .join(" "),
    )
    .join(" ");
}

export function projectedDotsPath(
  segments: readonly (readonly PlotPoint[])[],
  range: PlotRange,
  height: number,
  xOf: (at: number) => number,
): string {
  return segments.flat().map((point) => `M${projectedCoordinates(point, range, height, xOf)}h0`).join(" ");
}

export function nearestStop(chart: FlowChart, at: number): AxisMark {
  return chart.stops.reduce((best, stop) => (Math.abs(stop.at - at) < Math.abs(best.at - at) ? stop : best));
}

export const valueAt = (chart: FlowChart, key: LineKey, at: number): number | null => chart.series[key].flat().find((point) => point.at === at)?.value ?? null;

export const levelAt = (chart: FlowChart, at: number): number | null => chart.levels.findLast((point) => point.at <= at)?.value ?? null;

export const lastValue = (chart: FlowChart, key: LineKey): number | null => chart.series[key].at(-1)?.at(-1)?.value ?? null;

export const contractsAt = (chart: FlowChart, key: LineKey, at: number): number | null =>
  chart.contracts?.[key]?.get(at) ?? null;
