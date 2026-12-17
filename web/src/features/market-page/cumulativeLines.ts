import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { FuturesSubject } from "./futuresFlow";

export const SUBJECTS = ["individual", "foreign", "institution", "program"] as const;
export type Subject = (typeof SUBJECTS)[number];

export const SUBJECT_LABEL: Record<Subject, string> = { individual: "개인", foreign: "외국인", institution: "기관", program: "프로그램" };

export const FUTURES_LINE_KEYS = ["futuresForeign", "futuresInstitution", "futuresIndividual"] as const;
export type FuturesLineKey = (typeof FUTURES_LINE_KEYS)[number];

export const LINE_KEYS = [...SUBJECTS, ...FUTURES_LINE_KEYS] as const;
export type LineKey = (typeof LINE_KEYS)[number];

export const FUTURES_LINE_SUBJECT: Record<FuturesLineKey, FuturesSubject> = {
  futuresForeign: "foreign",
  futuresInstitution: "institution",
  futuresIndividual: "individual",
};

export const LINE_LABEL: Record<LineKey, string> = {
  ...SUBJECT_LABEL,
  futuresForeign: "선물 외국인",
  futuresInstitution: "선물 기관",
  futuresIndividual: "선물 개인",
};

const FIELD = {
  individual: "individualEok",
  foreign: "foreignEok",
  institution: "institutionEok",
  program: "programEok",
  futuresForeign: "futuresForeignEok",
  futuresInstitution: "futuresInstitutionEok",
  futuresIndividual: "futuresIndividualEok",
} as const satisfies Record<LineKey, keyof MarketOverviewIntradayPoint>;

export interface LinePoint {
  at: number;
  eok: number;
}

export interface CumulativeLines {
  from: number;
  to: number;
  min: number;
  max: number;
  visible: ReadonlySet<LineKey>;
  series: Record<LineKey, LinePoint[][]>;
  spotRange: { from: number; to: number } | null;
}

function valueAt(point: MarketOverviewIntradayPoint, key: LineKey): number | null {
  const raw = point[FIELD[key]];
  return raw === null || raw === undefined ? null : Number(raw);
}

const hasAnyValue = (point: MarketOverviewIntradayPoint, keys: readonly LineKey[]): boolean =>
  keys.some((key) => valueAt(point, key) !== null);

const byLine = <T>(valueOf: (key: LineKey) => T): Record<LineKey, T> =>
  Object.fromEntries(LINE_KEYS.map((key) => [key, valueOf(key)])) as Record<LineKey, T>;

function segmentsOf(points: readonly MarketOverviewIntradayPoint[], key: LineKey): LinePoint[][] {
  const segments: LinePoint[][] = [];
  let segment: LinePoint[] = [];
  for (const point of points) {
    const eok = valueAt(point, key);
    if (eok === null) {
      if (segment.length > 0) segments.push(segment);
      segment = [];
      continue;
    }
    segment.push({ at: point.at, eok });
  }
  if (segment.length > 0) segments.push(segment);
  return segments;
}

export function cumulativeLines(
  points: readonly MarketOverviewIntradayPoint[],
  visible: ReadonlySet<LineKey> = new Set(LINE_KEYS),
): CumulativeLines | null {
  const ordered = points.toSorted((a, b) => a.at - b.at);
  const spotPoints = ordered.filter((point) => hasAnyValue(point, SUBJECTS));
  const spotRange = spotPoints.length > 0 ? { from: spotPoints[0]!.at, to: spotPoints.at(-1)!.at } : null;
  const axisKeys = [...SUBJECTS, ...FUTURES_LINE_KEYS.filter((key) => visible.has(key))];
  const active = ordered.filter((point) => hasAnyValue(point, axisKeys));
  if (active.length === 0) return null;

  const from = active[0]!.at;
  const to = active.at(-1)!.at;
  const span = ordered.filter((point) => point.at >= from && point.at <= to);
  const series = byLine((key) => (visible.has(key) ? segmentsOf(span, key) : []));
  const values = LINE_KEYS.flatMap((key) => series[key].flat().map((point) => point.eok));
  return {
    from,
    to,
    min: values.reduce((low, eok) => Math.min(low, eok), 0),
    max: values.reduce((high, eok) => Math.max(high, eok), 0),
    visible,
    series,
    spotRange,
  };
}

export function drawnFuturesLines(lines: CumulativeLines): FuturesLineKey[] {
  return FUTURES_LINE_KEYS.filter((key) => lines.series[key].length > 0);
}

export interface Frame {
  width: number;
  height: number;
}

function segmentsPath(segments: readonly LinePoint[][], lines: CumulativeLines, frame: Frame): string {
  const spanX = Math.max(lines.to - lines.from, 1);
  const spanY = Math.max(lines.max - lines.min, 1);
  const x = (at: number) => ((at - lines.from) / spanX) * frame.width;
  const y = (eok: number) => frame.height - ((eok - lines.min) / spanY) * frame.height;
  return segments
    .map((segment) =>
      (segment.length === 1 ? [segment[0]!, segment[0]!] : segment)
        .map((point, i) => `${i === 0 ? "M" : "L"}${x(point.at).toFixed(1)} ${y(point.eok).toFixed(1)}`)
        .join(" "),
    )
    .join(" ");
}

export function linePath(lines: CumulativeLines, key: LineKey, frame: Frame): string {
  return segmentsPath(lines.series[key], lines, frame);
}

export function extendedBands(lines: CumulativeLines, frame: Frame): Array<{ x: number; width: number }> {
  if (drawnFuturesLines(lines).length === 0 || lines.spotRange === null) return [];
  const spanX = Math.max(lines.to - lines.from, 1);
  const x = (at: number) => ((at - lines.from) / spanX) * frame.width;
  const bands: Array<{ x: number; width: number }> = [];
  if (lines.from < lines.spotRange.from) {
    bands.push({ x: 0, width: x(lines.spotRange.from) });
  }
  if (lines.to > lines.spotRange.to) {
    const start = x(lines.spotRange.to);
    bands.push({ x: start, width: frame.width - start });
  }
  return bands;
}

export function zeroY(lines: CumulativeLines, frame: Frame): number {
  const spanY = Math.max(lines.max - lines.min, 1);
  return frame.height - ((0 - lines.min) / spanY) * frame.height;
}

export function pointTimes(lines: CumulativeLines): number[] {
  const times = new Set<number>();
  for (const key of LINE_KEYS) for (const segment of lines.series[key]) for (const point of segment) times.add(point.at);
  return [...times].toSorted((a, b) => a - b);
}

export function nearestTime(lines: CumulativeLines, at: number): number {
  const times = pointTimes(lines);
  return times.reduce((best, time) => (Math.abs(time - at) < Math.abs(best - at) ? time : best), times[0] ?? lines.from);
}

export function valuesAt(lines: CumulativeLines, at: number): Record<LineKey, number | null> {
  return byLine((key) => lines.series[key].flat().find((point) => point.at === at)?.eok ?? null);
}

export function lastValues(lines: CumulativeLines): Record<LineKey, number | null> {
  return byLine((key) => lines.series[key].at(-1)?.at(-1)?.eok ?? null);
}

export function yFraction(lines: CumulativeLines, eok: number): number {
  return 1 - (eok - lines.min) / Math.max(lines.max - lines.min, 1);
}

export function spreadLabels(fractions: readonly number[], gap: number): number[] {
  const order = fractions.map((fraction, index) => ({ fraction, index })).toSorted((a, b) => a.fraction - b.fraction);
  const placed = order.map((entry) => entry.fraction);
  for (let i = 1; i < placed.length; i += 1) placed[i] = Math.max(placed[i]!, placed[i - 1]! + gap);
  if ((placed.at(-1) ?? 0) > 1) {
    placed[placed.length - 1] = 1;
    for (let i = placed.length - 2; i >= 0; i -= 1) placed[i] = Math.min(placed[i]!, placed[i + 1]! - gap);
  }
  const result = new Array<number>(fractions.length).fill(0);
  order.forEach((entry, i) => { result[entry.index] = placed[i]!; });
  return result;
}
