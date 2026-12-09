import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";

export const SUBJECTS = ["individual", "foreign", "institution", "program"] as const;
export type Subject = (typeof SUBJECTS)[number];

export const SUBJECT_LABEL: Record<Subject, string> = { individual: "개인", foreign: "외국인", institution: "기관", program: "프로그램" };

export const LINE_KEYS = [...SUBJECTS, "futuresForeign"] as const;
export type LineKey = (typeof LINE_KEYS)[number];

export const LINE_LABEL: Record<LineKey, string> = { ...SUBJECT_LABEL, futuresForeign: "선물 외국인" };

const FIELD: Record<Subject, "individualEok" | "foreignEok" | "institutionEok" | "programEok"> = {
  individual: "individualEok",
  foreign: "foreignEok",
  institution: "institutionEok",
  program: "programEok",
};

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
  series: Record<Subject, LinePoint[][]>;
  futuresForeign: LinePoint[][];
  spotRange: { from: number; to: number } | null;
}

function hasAnySpotValue(point: MarketOverviewIntradayPoint): boolean {
  return (
    point.individualEok !== null ||
    point.foreignEok !== null ||
    point.institutionEok !== null ||
    point.programEok !== null
  );
}

export function cumulativeLines(
  points: readonly MarketOverviewIntradayPoint[],
  visible: ReadonlySet<LineKey> = new Set(LINE_KEYS),
): CumulativeLines | null {
  if (points.length === 0) return null;
  const ordered = points.toSorted((a, b) => a.at - b.at);
  const spotPoints = ordered.filter(hasAnySpotValue);
  const includeFutures = visible.has("futuresForeign");
  const spotRange = spotPoints.length > 0 ? { from: spotPoints[0]!.at, to: spotPoints.at(-1)!.at } : null;

  const active = includeFutures
    ? ordered.filter((point) => hasAnySpotValue(point) || point.futuresForeignEok !== undefined)
    : spotPoints;
  if (active.length === 0) return null;

  const from = active[0]!.at;
  const to = active.at(-1)!.at;
  const span = ordered.filter((point) => point.at >= from && point.at <= to);

  const series = { individual: [], foreign: [], institution: [], program: [] } as Record<Subject, LinePoint[][]>;
  let min = 0;
  let max = 0;
  for (const subject of SUBJECTS.filter((key) => visible.has(key))) {
    let segment: LinePoint[] = [];
    for (const point of span) {
      const raw = point[FIELD[subject]];
      if (raw === null) {
        if (segment.length > 0) series[subject].push(segment);
        segment = [];
        continue;
      }
      const eok = Number(raw);
      min = Math.min(min, eok);
      max = Math.max(max, eok);
      segment.push({ at: point.at, eok });
    }
    if (segment.length > 0) series[subject].push(segment);
  }

  const futuresForeign: LinePoint[][] = [];
  if (includeFutures) {
    let segment: LinePoint[] = [];
    for (const point of span) {
      const raw = point.futuresForeignEok;
      if (raw === undefined) {
        if (segment.length > 0) futuresForeign.push(segment);
        segment = [];
        continue;
      }
      min = Math.min(min, raw);
      max = Math.max(max, raw);
      segment.push({ at: point.at, eok: raw });
    }
    if (segment.length > 0) futuresForeign.push(segment);
  }

  return { from, to, min, max, visible, series, futuresForeign, spotRange };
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

export function linePath(lines: CumulativeLines, subject: Subject, frame: Frame): string {
  return segmentsPath(lines.series[subject], lines, frame);
}

export function futuresLinePath(lines: CumulativeLines, frame: Frame): string {
  return segmentsPath(lines.futuresForeign, lines, frame);
}

export function extendedBands(lines: CumulativeLines, frame: Frame): Array<{ x: number; width: number }> {
  if (lines.futuresForeign.length === 0 || lines.spotRange === null) return [];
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
  for (const subject of SUBJECTS) for (const segment of lines.series[subject]) for (const point of segment) times.add(point.at);
  for (const segment of lines.futuresForeign) for (const point of segment) times.add(point.at);
  return [...times].toSorted((a, b) => a - b);
}

export function nearestTime(lines: CumulativeLines, at: number): number {
  const times = pointTimes(lines);
  return times.reduce((best, time) => (Math.abs(time - at) < Math.abs(best - at) ? time : best), times[0] ?? lines.from);
}

export function valuesAt(lines: CumulativeLines, at: number): Record<Subject, number | null> {
  const found = {} as Record<Subject, number | null>;
  for (const subject of SUBJECTS) found[subject] = lines.series[subject].flat().find((point) => point.at === at)?.eok ?? null;
  return found;
}

export function futuresValueAt(lines: CumulativeLines, at: number): number | null {
  return lines.futuresForeign.flat().find((point) => point.at === at)?.eok ?? null;
}

export function lastValues(lines: CumulativeLines): Record<Subject, number | null> {
  const found = {} as Record<Subject, number | null>;
  for (const subject of SUBJECTS) found[subject] = lines.series[subject].at(-1)?.at(-1)?.eok ?? null;
  return found;
}

export function lastFuturesValue(lines: CumulativeLines): number | null {
  return lines.futuresForeign.at(-1)?.at(-1)?.eok ?? null;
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
