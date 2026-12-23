import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { SweepAxis } from "../../api/generated/SweepAxis";
import { mapPercent } from "./report/neighborMap";

export type SweepMetric = "cagr" | "total" | "sharpe" | "mdd";

export const SWEEP_METRICS: ReadonlyArray<{ key: SweepMetric; label: string }> = [
  { key: "cagr", label: "한 해 수익률" },
  { key: "total", label: "총수익률" },
  { key: "sharpe", label: "샤프" },
  { key: "mdd", label: "MDD" },
];

export function metricValue(metric: SweepMetric, m: BacktestMetrics): number | null {
  const value = metric === "cagr" ? m.cagr : metric === "total" ? m.totalReturn : metric === "sharpe" ? m.sharpe : m.maxDrawdown;
  return value !== null && Number.isFinite(value) ? value : null;
}

export function metricText(metric: SweepMetric, value: number | null): string {
  if (value === null) return "—";
  if (metric === "sharpe") return value.toFixed(2).replace("-", "−");
  return mapPercent(metric === "mdd" ? -value : value);
}

const score = (metric: SweepMetric, value: number) => (metric === "mdd" ? -value : value);

export type Grid = Array<Array<BacktestMetrics | null>>;

export function emptyGrid(columns: number, rows: number): Grid {
  return Array.from({ length: rows }, () => Array.from({ length: columns }, () => null));
}

export interface Shade {
  level: number;
  dir: "up" | "down";
}

export function shades(grid: Grid, metric: SweepMetric): Array<Array<Shade | null>> {
  const scores = grid.flat().flatMap((m) => {
    const v = m && metricValue(metric, m);
    return v === null || v === undefined ? [] : [score(metric, v)];
  });
  if (scores.length === 0) return grid.map((row) => row.map(() => null));
  const lo = Math.min(...scores);
  const hi = Math.max(...scores);
  const mid = (lo + hi) / 2;
  const half = (hi - lo) / 2 || 1;
  return grid.map((row) =>
    row.map((m) => {
      const v = m && metricValue(metric, m);
      if (v === null || v === undefined) return null;
      const s = score(metric, v);
      const level = Math.min(4, Math.max(1, Math.ceil((Math.abs(s - mid) / half) * 4)));
      return { level, dir: s >= mid ? "up" : "down" };
    }),
  );
}

export interface Verdict {
  x: number;
  y: number;
  kind: "plateau" | "peak";
  text: string;
}

const NEAR_SHARE = 0.2;

function place(x: SweepAxis, y: SweepAxis | null, cx: number, cy: number): string {
  return y ? `${x.label} ${x.values[cx]} · ${y.label} ${y.values[cy]}` : `${x.label} ${x.values[cx]}`;
}

export function verdict(grid: Grid, metric: SweepMetric, x: SweepAxis, y: SweepAxis | null): Verdict | null {
  const scored: Array<{ cx: number; cy: number; s: number }> = [];
  grid.forEach((row, cy) =>
    row.forEach((m, cx) => {
      const v = m && metricValue(metric, m);
      if (v !== null && v !== undefined) scored.push({ cx, cy, s: score(metric, v) });
    }),
  );
  if (scored.length < 2) return null;
  const best = scored.reduce((a, b) => (b.s > a.s ? b : a));
  const lo = Math.min(...scored.map((c) => c.s));
  const near = best.s - (best.s - lo) * NEAR_SHARE;
  const neighbours = scored.filter((c) => (c.cx !== best.cx || c.cy !== best.cy) && Math.abs(c.cx - best.cx) <= 1 && Math.abs(c.cy - best.cy) <= 1);
  if (neighbours.length === 0) return null;
  const close = neighbours.filter((c) => c.s >= near).length;
  const at = place(x, y, best.cx, best.cy);
  if (close * 2 >= neighbours.length) {
    return { x: best.cx, y: best.cy, kind: "plateau", text: `가장 좋은 칸(${at}) 둘레도 비슷합니다. 값이 조금 바뀌어도 성과가 유지될 가능성이 큽니다.` };
  }
  return { x: best.cx, y: best.cy, kind: "peak", text: `가장 좋은 칸(${at})만 두드러지고 둘레는 떨어집니다. 지난 자료에만 맞춘 값일 수 있습니다.` };
}
