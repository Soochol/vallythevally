import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewCreditDay } from "../../api/generated/MarketOverviewCreditDay";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewFuturesNight } from "../../api/generated/MarketOverviewFuturesNight";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import {
  computeFoldedTimeTicks,
  computeTimeDomain,
  computeTimeScale,
  computeTimeTicks,
  EXTENDED_END,
  EXTENDED_START,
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
import { kstDayStartOfIsoDate, kstIsoDate } from "../../lib/kst";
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

export type MarketColumnId = "kospi" | "kosdaq" | "futures";

export type MarketHover =
  | { readonly kind: "time"; readonly at: number; readonly source: MarketColumnId; readonly night: boolean }
  | { readonly kind: "date"; readonly date: string; readonly source: MarketColumnId };

export const PERIOD_START_DATE = "__start__";

export interface PlotPoint {
  at: number;
  value: number;
}

export interface AxisMark {
  at: number;
  label: string;
  readonly date?: string;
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
  readonly voidUntilAt?: number;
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
  const dayStart = kstDayStartOfIsoDate(day);
  const [from, to] = [dayStart + EXTENDED_START * 60, dayStart + EXTENDED_END * 60];
  const [regularFrom, regularTo] = [dayStart + REGULAR_START * 60, dayStart + REGULAR_END * 60];
  const levels = minuteBars.filter((bar) => bar.t >= regularFrom && bar.t <= regularTo).map((bar) => ({ at: bar.t, value: bar.c }));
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
      sessionWindow: { min: EXTENDED_START, max: EXTENDED_END },
      anchors: [EXTENDED_START, 14 * 60, EXTENDED_END],
    },
    stops: plottedPoints.map(({ at }) => ({ at, label: formatKstClock(at) })),
    series,
    levels,
    markLabel: formatKstClock,
  };
}

const dotted = (date: string): string => date.replaceAll("-", ".");

const DETAIL_LINES = [
  ...INSTITUTION_DETAIL_LINES,
  "otherCorporation",
] as const satisfies readonly (keyof MarketInstitutionDetailEok)[];

function keptStops(dates: readonly string[], unit: FlowUnit): number[] {
  const stops = [0];
  for (let index = 0; index < dates.length; index += 1) {
    if (isLastOfUnit(dates, index, unit)) stops.push(index + 1);
  }
  return stops;
}

function bucketedRunningTotals(
  dates: readonly string[],
  netByDate: ReadonlyMap<string, number>,
  kept: readonly number[],
): { at: number; value: number | null }[] {
  const firstIdx = dates.findIndex((date) => netByDate.has(date));
  if (firstIdx === -1) return [];

  const points: { at: number; value: number | null }[] = [];
  let total = 0;
  let dayIndex = 0;

  for (const at of kept) {
    if (at === 0) {
      if (firstIdx === 0) points.push({ at: 0, value: 0 });
      continue;
    }
    let bucketHasData = false;
    while (dayIndex < at) {
      const net = netByDate.get(dates[dayIndex]!);
      if (net !== undefined) {
        total += net;
        bucketHasData = true;
      }
      dayIndex += 1;
    }
    points.push({ at, value: bucketHasData ? total : null });
  }
  return points;
}

export function periodChart(
  investors: readonly MarketOverviewInvestorDay[],
  dayBars: readonly Bar[],
  unit: FlowUnit,
  program?: readonly MarketOverviewProgramDay[] | null,
): FlowChart | null {
  if (investors.length === 0) return null;
  const dates = investors.map((day) => day.date);
  const closeByDate = new Map(dayBars.map((bar) => [kstIsoDate(bar.t), bar.c]));
  const dateBefore = [...closeByDate.keys()].filter((date) => date < dates[0]!).toSorted().at(-1);
  const axis = [dateBefore ?? null, ...dates];
  const kept = keptStops(dates, unit);
  const lineOf = (netByDate: ReadonlyMap<string, number>) => segmentsOf(bucketedRunningTotals(dates, netByDate, kept));
  const investorLine = (netOf: (day: MarketOverviewInvestorDay) => bigint) =>
    lineOf(new Map(investors.map((day) => [day.date, Number(netOf(day))])));
  const detailLine = (key: (typeof DETAIL_LINES)[number]) => {
    const netByDate = new Map<string, number>();
    for (const day of investors) {
      const value = day.institutionDetailEok?.[key];
      if (value !== undefined) netByDate.set(day.date, value);
    }
    return lineOf(netByDate);
  };
  const programLine = (read: (day: MarketOverviewProgramDay) => number) =>
    program === null || program === undefined || program.length === 0
      ? []
      : lineOf(new Map(program.map((day) => [day.date, read(day)])));

  const series: Record<LineKey, readonly (readonly PlotPoint[])[]> = {
    ...byLine((): PlotPoint[][] => []),
    foreign: investorLine((day) => day.foreignEok),
    institution: investorLine((day) => day.institutionEok),
    individual: investorLine((day) => day.individualEok),
    arbitrage: programLine((day) => day.arbitrageEok),
    nonArbitrage: programLine((day) => day.nonArbitrageEok),
  };
  for (const key of DETAIL_LINES) {
    series[key] = detailLine(key);
  }

  const labelAt = (at: number): string => axis[at] ?? dates[0]!;
  const dayStart = crossesYear(labelAt(0), dates.at(-1)!) ? 2 : 5;
  return {
    from: 0,
    to: dates.length,
    xAxis: { kind: "linear" },
    stops: kept.map((at) => ({
      at,
      label: at === 0 && dateBefore === undefined ? "시작" : dotted(labelAt(at)),
      date: at === 0 ? PERIOD_START_DATE : dates[at - 1]!,
    })),
    series,
    levels: kept.flatMap((at) => {
      const date = axis[at];
      const close = date === null || date === undefined ? undefined : closeByDate.get(date);
      return close === undefined ? [] : [{ at, value: close }];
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
  const dayStart = kstDayStartOfIsoDate(day);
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
  const dayStart = kstDayStartOfIsoDate(night.sessionDay);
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

export function futuresPeriodChart(
  days: readonly MarketOverviewFuturesDay[],
  referenceDates?: readonly KstDate[],
  unit: FlowUnit = "day",
): FlowChart | null {
  if (days.length === 0) return null;
  const ordered = days.toSorted((a, b) => a.date.localeCompare(b.date));
  const hasReference = referenceDates !== undefined && referenceDates.length > 0;
  const dates: readonly KstDate[] = hasReference ? referenceDates : ordered.map((day) => day.date);
  const dayByDate = new Map(ordered.map((day) => [day.date, day]));
  const firstCoveredIdx = dates.findIndex((date) => dayByDate.has(date));
  if (firstCoveredIdx === -1) return null;

  const coveredDays = dates.flatMap((date) => {
    const day = dayByDate.get(date);
    return day === undefined ? [] : [day];
  });
  const kept = keptStops(dates, unit);
  const totalsOf = (netOf: (day: MarketOverviewFuturesDay) => number) =>
    bucketedRunningTotals(dates, new Map(coveredDays.map((day) => [day.date, netOf(day)])), kept);
  const foreignTotals = totalsOf((day) => day.foreignEok);
  const institutionTotals = totalsOf((day) => day.institutionEok);
  const individualTotals = totalsOf((day) => day.individualEok);

  const cumulativeContracts = (read: (day: MarketOverviewFuturesDay) => number | undefined): Map<number, number> => {
    const netByDate = new Map<string, number>();
    for (const day of coveredDays) {
      const value = read(day);
      if (value === undefined) return new Map();
      netByDate.set(day.date, value);
    }
    return new Map(
      bucketedRunningTotals(dates, netByDate, kept).flatMap(({ at, value }) =>
        value === null ? [] : [[at, value] as const],
      ),
    );
  };

  const firstNonNullAt = foreignTotals.find((point) => point.value !== null)?.at;
  const voidUntilAt = firstCoveredIdx > 0 ? firstNonNullAt : undefined;
  const labelAt = (at: number): string => (at === 0 ? dates[0]! : dates[at - 1]!);
  const sliceStart = crossesYear(dates[0]!, dates.at(-1)!) ? 2 : 5;
  const empty = byLine((): PlotPoint[][] => []);

  return {
    from: 0,
    to: dates.length,
    xAxis: { kind: "linear" },
    stops: kept.map((at) => ({
      at,
      label: at === 0 ? "시작" : dotted(dates[at - 1]!),
      date: at === 0 ? PERIOD_START_DATE : dates[at - 1]!,
    })),
    series: {
      ...empty,
      foreign: segmentsOf(foreignTotals),
      institution: segmentsOf(institutionTotals),
      individual: segmentsOf(individualTotals),
    },
    levels: [],
    contracts: {
      foreign: cumulativeContracts((day) => day.foreignContracts),
      institution: cumulativeContracts((day) => day.institutionContracts),
      individual: cumulativeContracts((day) => day.individualContracts),
    },
    ...(voidUntilAt === undefined ? {} : { voidUntilAt }),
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

export const projectedY = (range: PlotRange, value: number, height: number, pad = 0): number =>
  pad + yFraction(range, value) * Math.max(1, height - pad * 2);

const projectedCoordinates = (
  { at, value }: PlotPoint,
  range: PlotRange,
  height: number,
  xOf: (at: number) => number,
  pad = 0,
): string => `${xOf(at).toFixed(1)} ${projectedY(range, value, height, pad).toFixed(1)}`;

export function projectedLinePath(
  segments: readonly (readonly PlotPoint[])[],
  range: PlotRange,
  height: number,
  xOf: (at: number) => number,
  pad = 0,
): string {
  return segments
    .map((segment) =>
      (segment.length === 1 ? [segment[0]!, segment[0]!] : segment)
        .map((point, index) => `${index === 0 ? "M" : "L"}${projectedCoordinates(point, range, height, xOf, pad)}`)
        .join(" "),
    )
    .join(" ");
}

export function projectedAreaPath(
  segments: readonly (readonly PlotPoint[])[],
  range: PlotRange,
  height: number,
  xOf: (at: number) => number,
  ruleY: number,
  pad = 0,
): string {
  return segments
    .filter((segment) => segment.length > 1)
    .map((segment) => `${projectedLinePath([segment], range, height, xOf, pad)} L${xOf(segment.at(-1)!.at).toFixed(2)},${ruleY.toFixed(2)} L${xOf(segment[0]!.at).toFixed(2)},${ruleY.toFixed(2)} Z`)
    .join(" ");
}

export function projectedDotsPath(
  segments: readonly (readonly PlotPoint[])[],
  range: PlotRange,
  height: number,
  xOf: (at: number) => number,
  pad = 0,
): string {
  return segments.flat().map((point) => `M${projectedCoordinates(point, range, height, xOf, pad)}h0`).join(" ");
}

export function nearestStop(chart: FlowChart, at: number): AxisMark {
  return chart.stops.reduce((best, stop) => (Math.abs(stop.at - at) < Math.abs(best.at - at) ? stop : best));
}

export function resolveSyncedHover(chart: FlowChart, hover: MarketHover | null, isNight = false): AxisMark | null {
  if (hover === null || chart.stops.length === 0) return null;
  switch (hover.kind) {
    case "time": {
      if (chart.xAxis.kind !== "intraday" || isNight !== hover.night) return null;
      const first = chart.stops[0]!.at;
      const last = chart.stops.at(-1)!.at;
      if (hover.at < first || hover.at > last) return null;
      return nearestStop(chart, hover.at);
    }
    case "date": {
      if (chart.xAxis.kind !== "linear") return null;
      return chart.stops.find((stop) => stop.date === hover.date) ?? null;
    }
    default: {
      const _exhaustive: never = hover;
      return _exhaustive;
    }
  }
}

export const valueAt = (chart: FlowChart, key: LineKey, at: number): number | null => chart.series[key].flat().find((point) => point.at === at)?.value ?? null;

export const levelAt = (chart: FlowChart, at: number): number | null => chart.levels.findLast((point) => point.at <= at)?.value ?? null;

export const lastValue = (chart: FlowChart, key: LineKey): number | null => chart.series[key].at(-1)?.at(-1)?.value ?? null;

export const contractsAt = (chart: FlowChart, key: LineKey, at: number): number | null =>
  chart.contracts?.[key]?.get(at) ?? null;
