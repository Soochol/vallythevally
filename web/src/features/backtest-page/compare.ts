import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../api/generated/BacktestResult";

export interface Pinned {
  name: string;
  result: BacktestResult;
}

export interface Aligned {
  dates: string[];
  a: Array<number | null>;
  b: Array<number | null>;
}

function indexed(result: BacktestResult): Map<string, number> {
  const start = result.metrics.startEquity;
  return new Map(result.equity.map((p) => [p.date, (p.equity / start) * 100]));
}

export function alignEquity(a: BacktestResult, b: BacktestResult): Aligned {
  const left = indexed(a);
  const right = indexed(b);
  const dates = [...new Set([...left.keys(), ...right.keys()])].sort();
  return { dates, a: dates.map((d) => left.get(d) ?? null), b: dates.map((d) => right.get(d) ?? null) };
}

type Kind = "percent" | "ratio" | "count";

interface Metric {
  key: string;
  label: string;
  kind: Kind;
  better: "higher" | "lower" | null;
  read: (m: BacktestMetrics) => number | null;
}

const METRICS: Metric[] = [
  { key: "total", label: "총수익률", kind: "percent", better: "higher", read: (m) => m.totalReturn },
  { key: "cagr", label: "CAGR", kind: "percent", better: "higher", read: (m) => m.cagr },
  { key: "mdd", label: "MDD", kind: "percent", better: "lower", read: (m) => m.maxDrawdown },
  { key: "sharpe", label: "샤프", kind: "ratio", better: "higher", read: (m) => m.sharpe },
  { key: "sortino", label: "소르티노", kind: "ratio", better: "higher", read: (m) => m.sortino },
  { key: "win", label: "승률", kind: "percent", better: "higher", read: (m) => m.winRate },
  { key: "payoff", label: "손익비", kind: "ratio", better: "higher", read: (m) => m.payoffRatio },
  { key: "pf", label: "수익 팩터", kind: "ratio", better: "higher", read: (m) => m.profitFactor },
  { key: "trades", label: "거래 수", kind: "count", better: null, read: (m) => m.trades },
];

export interface Row {
  key: string;
  label: string;
  a: string;
  b: string;
  diff: string;
  verdict: "better" | "worse" | null;
}

const finite = (v: number | null): v is number => v !== null && Number.isFinite(v);

function shown(kind: Kind, key: string, v: number | null): string {
  if (!finite(v)) return "—";
  if (kind === "percent") return `${((key === "mdd" ? -v : v) * 100).toFixed(1)}%`;
  if (kind === "ratio") return v.toFixed(2);
  return v.toLocaleString("ko-KR");
}

const signed = (v: number, text: string) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${text}`;

function difference(kind: Kind, key: string, a: number | null, b: number | null): string {
  if (!finite(a) || !finite(b)) return "—";
  const d = key === "mdd" ? a - b : b - a;
  if (kind === "percent") return signed(d, `${Math.abs(d * 100).toFixed(1)}%p`);
  if (kind === "ratio") return signed(d, Math.abs(d).toFixed(2));
  return signed(d, Math.abs(d).toLocaleString("ko-KR"));
}

export function metricRows(a: BacktestMetrics, b: BacktestMetrics): Row[] {
  return METRICS.map((metric) => {
    const x = metric.read(a);
    const y = metric.read(b);
    const delta = finite(x) && finite(y) ? y - x : 0;
    const verdict = metric.better === null || delta === 0 || Math.abs(delta) < 1e-12 ? null : (metric.better === "higher") === delta > 0 ? "better" : "worse";
    return { key: metric.key, label: metric.label, a: shown(metric.kind, metric.key, x), b: shown(metric.kind, metric.key, y), diff: difference(metric.kind, metric.key, x, y), verdict };
  });
}

export interface SheetRow {
  key: string;
  label: string;
  value: string;
}

export function metricSheet(m: BacktestMetrics): SheetRow[] {
  const rows = METRICS.map((metric) => ({ key: metric.key, label: metric.key === "sharpe" ? "샤프(무위험 0%)" : metric.label, value: shown(metric.kind, metric.key, metric.read(m)) }));
  return [
    ...rows,
    { key: "open", label: "미청산", value: m.openTrades.toLocaleString("ko-KR") },
    { key: "held", label: "평균 보유", value: finite(m.averageBarsHeld) ? `${m.averageBarsHeld.toFixed(1)}봉` : "—" },
    { key: "start", label: "시작 자산", value: Math.round(m.startEquity).toLocaleString("ko-KR") },
    { key: "end", label: "끝 자산", value: Math.round(m.endEquity).toLocaleString("ko-KR") },
  ];
}
