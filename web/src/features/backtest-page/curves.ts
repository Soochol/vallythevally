import type { BacktestMonth } from "../../api/generated/BacktestMonth";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { alignEquity, indexedByDate, type Pinned } from "./compare";
import { illusionGap } from "./workbench";

export type LineKey = "b" | "a" | "ghost" | "bench";

export interface Line {
  key: LineKey;
  label: string;
  values: Array<number | null>;
}

export interface Curves {
  dates: string[];
  drawdown: Array<number | null>;
  lines: Line[];
  bars: number;
  pinned: boolean;
  illusion: number | null;
}

export interface Span {
  from: number;
  to: number;
}

export type Focus = { kind: "all" } | { kind: "range"; from: string; to: string } | { kind: "month"; month: string };

export const ALL: Focus = { kind: "all" };

export const monthOf = (focus: Focus) => (focus.kind === "month" ? focus.month : null);

export function curvesOf(result: BacktestResult, pinned: Pinned | null): Curves {
  const start = result.metrics.startEquity;
  const aligned = pinned ? alignEquity(pinned.result, result) : null;
  const dates = aligned ? aligned.dates : result.equity.map((p) => p.date);
  const onDates = (curve: ReadonlyArray<{ date: string; equity: number }>) => {
    const byDate = indexedByDate(curve, start);
    return dates.map((d) => byDate.get(d) ?? null);
  };
  const depth = new Map(result.equity.map((p) => [p.date, p.drawdown]));
  const lines: Line[] = [
    {
      key: "b",
      label: pinned ? "B 지금" : "수익곡선",
      values: aligned ? aligned.b : result.equity.map((p) => (p.equity / start) * 100),
    },
  ];
  if (pinned && aligned) lines.push({ key: "a", label: `A ${pinned.name}`, values: aligned.a });
  lines.push({
    key: "ghost",
    label: "비용이 없다면",
    values: onDates(result.ghost),
  });
  if (result.benchmark)
    lines.push({
      key: "bench",
      label: result.benchmark.name,
      values: onDates(result.benchmark.equity),
    });
  return {
    dates,
    drawdown: dates.map((d) => depth.get(d) ?? null),
    lines: lines.filter((line) => line.values.some((v) => v !== null)),
    bars: result.equity.length,
    pinned: pinned !== null,
    illusion: illusionGap(result),
  };
}

const commonPrefix = (date: string, bound: string): [string, string] => {
  const length = Math.min(date.length, bound.length);
  return [date.slice(0, length), bound.slice(0, length)];
};

const atLeast = (date: string, bound: string) => {
  const [d, b] = commonPrefix(date, bound);
  return d >= b;
};

const atMost = (date: string, bound: string) => {
  const [d, b] = commonPrefix(date, bound);
  return d <= b;
};

const spanWithin = (from: number, to: number): Span | null => (from < 0 || to - from < 1 ? null : { from, to });

function rangeSpan(dates: string[], from: string, to: string): Span | null {
  const first = dates.findIndex((d) => atLeast(d, from));
  let last = first;
  while (first >= 0 && last + 1 < dates.length && atMost(dates[last + 1]!, to)) last++;
  return spanWithin(first, last);
}

function monthSpan(dates: string[], month: string): Span | null {
  const first = dates.findIndex((d) => d.startsWith(month));
  let last = first;
  while (first >= 0 && last + 1 < dates.length && dates[last + 1]!.startsWith(month)) last++;
  return spanWithin(Math.max(0, first - 1), last);
}

export function pickableMonths(dates: string[]): Set<string> {
  const pickable = new Set<string>();
  dates.forEach((date, i) => {
    if (i > 0) pickable.add(date.slice(0, 7));
  });
  return pickable;
}

export function narrowedSpan(dates: string[], focus: Focus): Span | null {
  if (focus.kind === "range") return rangeSpan(dates, focus.from, focus.to);
  if (focus.kind === "month") return monthSpan(dates, focus.month);
  return null;
}

export function rangeOf(dates: string[], a: number, b: number): Focus | null {
  const [from, to] = a < b ? [a, b] : [b, a];
  return from < 0 || to >= dates.length || to - from < 1 ? null : { kind: "range", from: dates[from]!, to: dates[to]! };
}

export function focusFits(focus: Focus, dates: string[], months: BacktestMonth[]): boolean {
  if (focus.kind === "all") return true;
  const listed = focus.kind !== "month" || months.some((m) => monthKey(m.year, m.month) === focus.month);
  return listed && narrowedSpan(dates, focus) !== null;
}

export function rebased(values: Array<number | null>, span: Span): Array<number | null> {
  const window = values.slice(span.from, span.to + 1);
  const base = window.find((v): v is number => v !== null && v > 0);
  return base === undefined ? window.map(() => null) : window.map((v) => (v === null ? null : (v / base) * 100));
}

export const plotted = (values: Array<number | null>, span: Span, fromCapital: boolean) => (fromCapital ? values.slice(span.from, span.to + 1) : rebased(values, span));

export function drawdownWithin(values: Array<number | null>, span: Span): Array<number | null> {
  let peak = 0;
  return values.map((value, at) => {
    if (at < span.from || at > span.to || value === null) return null;
    peak = Math.max(peak, value);
    return peak > 0 ? (peak - value) / peak : null;
  });
}

export function niceTicks(lo: number, hi: number, count: number): number[] {
  const step0 = (hi - lo || Math.abs(hi) || 1) / count;
  const magnitude = 10 ** Math.floor(Math.log10(step0));
  const fraction = step0 / magnitude;
  const step = (fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10) * magnitude;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

export function valueTicks(scale: Scale, count: number): number[] {
  const inside = (v: number) => v > 0 && v >= scale.lo && v <= scale.hi;
  if (!scale.log || scale.lo <= 0 || scale.hi / scale.lo < 4) return niceTicks(scale.lo, scale.hi, count).filter(inside);
  const decades: number[] = [];
  for (let k = Math.floor(Math.log10(scale.lo)); k <= Math.ceil(Math.log10(scale.hi)); k++) decades.push(10 ** k);
  const fine = decades.flatMap((d) => [d, 2 * d, 5 * d]).filter(inside);
  return fine.length <= count * 2 ? fine : decades.filter(inside);
}

export interface Scale {
  lo: number;
  hi: number;
  log: boolean;
}

export function valueScale(series: ReadonlyArray<Array<number | null>>, log: boolean): Scale {
  let lo = 100;
  let hi = 100;
  for (const values of series) {
    for (const v of values) {
      if (v === null || (log && v <= 0)) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  const pad = (hi - lo) * 0.04 || 1;
  return { lo: log ? lo : lo - pad, hi: hi + pad, log };
}

export function heightOf(scale: Scale, v: number): number {
  const f = (x: number) => (scale.log ? Math.log(Math.max(x, Number.MIN_VALUE)) : x);
  return (f(scale.hi) - f(v)) / (f(scale.hi) - f(scale.lo) || 1);
}

export interface DateTick {
  at: number;
  label: string;
}

const UNITS: ReadonlyArray<{
  key: (d: string) => string;
  label: (d: string) => string;
}> = [
  { key: (d) => d.slice(0, 4), label: (d) => d.slice(0, 4) },
  {
    key: (d) => `${d.slice(0, 4)}Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3)}`,
    label: (d) => d.slice(2, 7),
  },
  { key: (d) => d.slice(0, 7), label: (d) => d.slice(2, 7) },
  { key: (d) => d.slice(0, 10), label: (d) => d.slice(5, 10) },
];

export function dateTicks(dates: string[], span: Span, most: number): DateTick[] {
  for (const unit of UNITS) {
    const ticks: DateTick[] = [];
    for (let i = span.from + 1; i <= span.to; i++) {
      if (unit.key(dates[i]!) !== unit.key(dates[i - 1]!)) ticks.push({ at: i, label: unit.label(dates[i]!) });
    }
    if (ticks.length >= 2 && ticks.length <= most) return ticks;
    if (ticks.length > most) {
      const every = Math.ceil(ticks.length / most);
      return ticks.filter((_, k) => k % every === 0);
    }
  }
  const count = Math.min(most, span.to - span.from);
  return Array.from({ length: count }, (_, k) => span.from + Math.round(((k + 1) * (span.to - span.from)) / (count + 1))).map((at) => ({ at, label: dates[at]!.slice(5) }));
}

export interface Episode {
  rank: number;
  start: number;
  trough: number;
  end: number;
  depth: number;
  length: string;
  recovered: boolean;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const instantOf = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)), Number(d.slice(11, 13) || 0), Number(d.slice(14, 16) || 0));

export function lengthBetween(a: string, b: string): string {
  const days = Math.round((instantOf(b.slice(0, 10)) - instantOf(a.slice(0, 10))) / DAY_MS);
  if (days > 0 || a.length <= 10) return `${days.toLocaleString("ko-KR")}일`;
  const minutes = Math.round((instantOf(b) - instantOf(a)) / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}시간 ${minutes % 60}분` : `${minutes}분`;
}

export function episodes(dates: string[], drawdown: Array<number | null>, span: Span, count: number): Episode[] {
  const found: Array<Omit<Episode, "rank">> = [];
  const spell = (start: number, trough: number, depth: number, end: number, recovered: boolean) => found.push({ start, trough, end, depth, recovered, length: lengthBetween(dates[start]!, dates[end]!) });
  let previous = -1;
  let start = -1;
  let trough = -1;
  let deepest = 0;
  for (let i = span.from; i <= span.to; i++) {
    const depth = drawdown[i];
    if (depth === null || depth === undefined) continue;
    if (depth > 0 && start < 0) [start, trough, deepest] = [previous < 0 ? i : previous, i, depth];
    else if (depth > deepest && start >= 0) [trough, deepest] = [i, depth];
    else if (depth === 0 && start >= 0) {
      spell(start, trough, deepest, i, true);
      [start, deepest] = [-1, 0];
    }
    previous = i;
  }
  if (start >= 0) spell(start, trough, deepest, previous, false);
  return found
    .sort((x, y) => y.depth - x.depth)
    .slice(0, count)
    .map((episode, k) => ({ ...episode, rank: k + 1 }));
}

export function episodeText(episode: Episode): string {
  return `−${(episode.depth * 100).toFixed(1)}% · ${episode.length}${episode.recovered ? "" : " · 회복 전"}`;
}

export interface HeatRow {
  year: number;
  cells: Array<number | null>;
  total: number;
}

export interface Heat {
  rows: HeatRow[];
  averages: Array<number | null>;
}

export function heatOf(months: BacktestMonth[]): Heat {
  const byYear = new Map<number, Array<number | null>>();
  for (const m of months) {
    const cells = byYear.get(m.year) ?? Array<number | null>(12).fill(null);
    cells[m.month - 1] = m.value;
    byYear.set(m.year, cells);
  }
  const rows = [...byYear.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, cells]) => ({
      year,
      cells,
      total: cells.reduce<number>((acc, v) => acc * (1 + (v ?? 0)), 1) - 1,
    }));
  const averages = Array.from({ length: 12 }, (_, k) => {
    const seen = rows.map((row) => row.cells[k]).filter((v): v is number => v !== null && v !== undefined);
    return seen.length === 0 ? null : seen.reduce((a, b) => a + b, 0) / seen.length;
  });
  return { rows, averages };
}

export const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

export function inMonth(trade: BacktestTrade, month: string | null): boolean {
  return month === null || trade.entryDate.startsWith(month) || (trade.exitDate?.startsWith(month) ?? false);
}
