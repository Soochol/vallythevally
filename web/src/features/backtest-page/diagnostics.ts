import type { BacktestExitReason } from "../../api/generated/BacktestExitReason";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTradeColumns } from "../../api/generated/BacktestTradeColumns";
import { REASON_LABEL } from "./trades";

export interface Dot {
  index: number;
  mae: number;
  ret: number;
  mfe: number;
  bars: number;
  reason: BacktestExitReason;
}

export function dotsOf(columns: BacktestTradeColumns): Dot[] {
  return columns.returnPct.map((ret, index) => ({ index, ret, mae: columns.maePct[index]!, mfe: columns.mfePct[index]!, bars: columns.barsHeld[index]!, reason: columns.reasons[columns.reason[index]!] ?? "signal" }));
}

const NEAR_STOP = 0.8;
const GIVE_BACK_FROM = 5;

export interface Finding {
  key: string;
  text: string;
  share: number;
  count: number;
}

export function findings(columns: BacktestTradeColumns): Finding[] {
  const n = columns.returnPct.length;
  if (n === 0) return [];
  const out: Finding[] = [];
  const stop = columns.stopLossPct;
  if (stop !== null) {
    const near = columns.returnPct.filter((ret, i) => ret > 0 && columns.maePct[i]! <= -stop * NEAR_STOP).length;
    out.push({ key: "stop", count: near, share: near / n, text: `손절선(−${stop.toFixed(1)}%)의 ${NEAR_STOP * 100}% 넘게 밀렸다가 수익으로 끝난 거래 ${((near / n) * 100).toFixed(1)}%(${near.toLocaleString("ko-KR")}건)` });
  }
  const gave = columns.returnPct.filter((ret, i) => columns.mfePct[i]! >= GIVE_BACK_FROM && ret < columns.mfePct[i]! / 2).length;
  out.push({ key: "giveback", count: gave, share: gave / n, text: `보유 중 +${GIVE_BACK_FROM}% 넘게 벌었다가 그 절반 넘게 돌려준 거래 ${((gave / n) * 100).toFixed(1)}%(${gave.toLocaleString("ko-KR")}건)` });
  return out;
}

export interface Histogram {
  bins: Array<{ from: number; to: number; count: number }>;
  mean: number;
  median: number;
  total: number;
  withoutTop: number;
  topCount: number;
}

const TOP_SHARE = 0.05;

function niceStep(span: number, target: number): number {
  const raw = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const f = raw / magnitude;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * magnitude;
}

export function histogramOf(columns: BacktestTradeColumns, target = 24): Histogram | null {
  const values = columns.returnPct;
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]!;
  const lo = q(0.01);
  const hi = q(0.99);
  const step = niceStep(Math.max(hi - lo, 1), target);
  const start = Math.floor(lo / step) * step;
  const count = Math.max(1, Math.floor((hi - start) / step) + 1);
  const bins = Array.from({ length: count }, (_, k) => ({ from: start + k * step, to: start + (k + 1) * step, count: 0 }));
  for (const v of values) {
    const k = Math.min(count - 1, Math.max(0, Math.floor((v - start) / step)));
    bins[k]!.count += 1;
  }
  const mid = sorted.length / 2;
  const median = sorted.length % 2 === 1 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const profits = [...columns.profit].sort((a, b) => b - a);
  const topCount = Math.max(1, Math.floor(profits.length * TOP_SHARE));
  const total = profits.reduce((a, b) => a + b, 0);
  const withoutTop = profits.slice(topCount).reduce((a, b) => a + b, 0);
  return { bins, mean: values.reduce((a, b) => a + b, 0) / values.length, median, total, withoutTop, topCount };
}

export interface Cell {
  profit: number;
  count: number;
}

export interface Grid {
  rows: string[];
  cols: string[];
  cells: Cell[][];
}

export const HOLD_BUCKETS: ReadonlyArray<{ label: string; upTo: number }> = [
  { label: "1봉", upTo: 1 },
  { label: "2~5봉", upTo: 5 },
  { label: "6~10봉", upTo: 10 },
  { label: "11~20봉", upTo: 20 },
  { label: "21~60봉", upTo: 60 },
  { label: "61봉~", upTo: Number.POSITIVE_INFINITY },
];

function gridOf(rows: string[], cols: string[], at: (i: number) => [number, number] | null, n: number, profit: (i: number) => number): Grid {
  const cells = rows.map(() => cols.map(() => ({ profit: 0, count: 0 })));
  for (let i = 0; i < n; i++) {
    const place = at(i);
    if (!place) continue;
    const cell = cells[place[0]]![place[1]]!;
    cell.profit += profit(i);
    cell.count += 1;
  }
  return { rows, cols, cells };
}

export function holdByReason(columns: BacktestTradeColumns): Grid {
  const used = [...new Set(columns.reason)].sort((a, b) => a - b);
  const cols = used.map((code) => REASON_LABEL[columns.reasons[code] ?? "signal"]);
  const rows = HOLD_BUCKETS.map((b) => b.label);
  const bucketOf = (bars: number) => HOLD_BUCKETS.findIndex((b) => bars <= b.upTo);
  return gridOf(rows, cols, (i) => [bucketOf(columns.barsHeld[i]!), used.indexOf(columns.reason[i]!)], columns.returnPct.length, (i) => columns.profit[i]!);
}

export const REGIME_LABEL = ["지수 120일선 위", "지수 120일선 아래", "판단 못 함"] as const;

export function yearByRegime(columns: BacktestTradeColumns): Grid {
  const yearOf = (i: number) => Math.floor(columns.entryDay[i]! / 10_000);
  const years = [...new Set(columns.entryDay.map((_, i) => yearOf(i)))].sort((a, b) => a - b);
  const regimeCol = (r: number) => (r > 0 ? 0 : r < 0 ? 1 : 2);
  const usedCols = [0, 1, 2].filter((c) => columns.regime.some((r) => regimeCol(r) === c));
  return gridOf(
    years.map(String),
    usedCols.map((c) => REGIME_LABEL[c]!),
    (i) => [years.indexOf(yearOf(i)), usedCols.indexOf(regimeCol(columns.regime[i]!))],
    columns.returnPct.length,
    (i) => columns.profit[i]!,
  );
}

export function tradeAt(columns: BacktestTradeColumns, index: number): { code: string; entryDate: string } {
  const text = String(columns.entryDay[index]!);
  const minute = columns.entryMinute[index] ?? 0;
  const day = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  const time = minute > 0 ? ` ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}` : "";
  return { code: columns.codes[columns.code[index]!]!, entryDate: `${day}${time}` };
}

export function findTradeIndex(shown: BacktestResult, index: number): number {
  const { code, entryDate } = tradeAt(shown.columns, index);
  const reason = shown.columns.reasons[shown.columns.reason[index]!];
  return shown.trades.findIndex(
    (t) =>
      t.code === code &&
      t.entryDate === entryDate &&
      t.reason === reason &&
      t.barsHeld === shown.columns.barsHeld[index] &&
      t.returnPct !== null &&
      Math.abs(t.returnPct - shown.columns.returnPct[index]!) <= 0.006,
  );
}

export const wholePercent = (v: number) => `${Math.round(v) || 0}%`;

export const tenThousands = (won: number) => (Math.round(won / 10_000) || 0).toLocaleString("ko-KR");
