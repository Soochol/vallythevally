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

type Kind = "percent" | "ratio" | "count" | "won" | "bars" | "times";

interface Metric {
  label: string;
  kind: Kind;
  better: "higher" | "lower" | null;
  read: (m: BacktestMetrics) => number | null;
}

const CATALOG = {
  total: { label: "총수익률", kind: "percent", better: "higher", read: (m) => m.totalReturn },
  cagr: { label: "CAGR", kind: "percent", better: "higher", read: (m) => m.cagr },
  monthWin: { label: "월 승률", kind: "percent", better: "higher", read: (m) => m.monthlyWinRate },
  start: { label: "시작 자산", kind: "won", better: null, read: (m) => m.startEquity },
  end: { label: "끝 자산", kind: "won", better: "higher", read: (m) => m.endEquity },
  mdd: { label: "MDD", kind: "percent", better: "lower", read: (m) => m.maxDrawdown },
  underwater: { label: "최장 낙폭 기간", kind: "bars", better: "lower", read: (m) => m.longestDrawdownBars },
  recovery: { label: "MDD 회복 기간", kind: "bars", better: "lower", read: (m) => m.recoveryBars },
  volatility: { label: "연 변동성", kind: "percent", better: "lower", read: (m) => m.volatility },
  sharpe: { label: "샤프", kind: "ratio", better: "higher", read: (m) => m.sharpe },
  sortino: { label: "소르티노", kind: "ratio", better: "higher", read: (m) => m.sortino },
  calmar: { label: "Calmar", kind: "ratio", better: "higher", read: (m) => m.calmar },
  trades: { label: "거래 수", kind: "count", better: null, read: (m) => m.positions },
  win: { label: "승률", kind: "percent", better: "higher", read: (m) => m.positionWinRate },
  expectancy: { label: "기대값", kind: "won", better: "higher", read: (m) => m.expectancy },
  averageReturn: { label: "평균 수익률", kind: "percent", better: "higher", read: (m) => m.averageReturn },
  averageWin: { label: "평균 수익", kind: "won", better: "higher", read: (m) => m.averageWin },
  averageLoss: { label: "평균 손실", kind: "won", better: "lower", read: (m) => m.averageLoss },
  best: { label: "최고 거래", kind: "percent", better: "higher", read: (m) => m.bestTrade },
  worst: { label: "최악 거래", kind: "percent", better: "higher", read: (m) => m.worstTrade },
  losingStreak: { label: "최대 연속 손실", kind: "count", better: "lower", read: (m) => m.maxConsecutiveLosses },
  sqn: { label: "SQN", kind: "ratio", better: "higher", read: (m) => m.sqn },
  fills: { label: "체결 수", kind: "count", better: null, read: (m) => m.trades },
  open: { label: "미청산", kind: "count", better: null, read: (m) => m.openTrades },
  fillWin: { label: "체결 승률", kind: "percent", better: "higher", read: (m) => m.winRate },
  payoff: { label: "손익비", kind: "ratio", better: "higher", read: (m) => m.payoffRatio },
  pf: { label: "수익 팩터", kind: "ratio", better: "higher", read: (m) => m.profitFactor },
  held: { label: "평균 보유", kind: "bars", better: null, read: (m) => m.averageBarsHeld },
  exposure: { label: "노출도", kind: "percent", better: null, read: (m) => m.exposure },
  turnover: { label: "회전율(연)", kind: "times", better: null, read: (m) => m.turnover },
} satisfies Record<string, Metric>;

export type MetricKey = keyof typeof CATALOG;

const COMPARED: MetricKey[] = ["total", "cagr", "mdd", "sharpe", "sortino", "calmar", "volatility", "win", "payoff", "pf", "expectancy", "trades"];

export const KPI_KEYS: MetricKey[] = ["total", "cagr", "mdd", "sharpe", "calmar", "pf", "win", "trades"];

const GROUPS: Array<{ key: string; label: string; keys: MetricKey[] }> = [
  { key: "returns", label: "수익", keys: ["total", "cagr", "monthWin", "start", "end"] },
  { key: "risk", label: "위험 · 무위험 수익률 0%", keys: ["mdd", "underwater", "recovery", "volatility", "sharpe", "sortino", "calmar"] },
  { key: "positions", label: "거래 · 포지션 기준", keys: ["trades", "win", "expectancy", "averageReturn", "averageWin", "averageLoss", "best", "worst", "losingStreak", "sqn"] },
  { key: "fills", label: "체결 기준", keys: ["fills", "open", "fillWin", "payoff", "pf", "held"] },
  { key: "usage", label: "운용", keys: ["exposure", "turnover"] },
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

const signedOf = (key: MetricKey, v: number) => (key === "mdd" ? -v : v);

function shown(kind: Kind, key: MetricKey, v: number | null, digits = 1): string {
  if (!finite(v)) return key === "recovery" ? "회복 못 함" : "—";
  if (kind === "percent") return `${(signedOf(key, v) * 100).toFixed(digits)}%`;
  if (kind === "ratio") return v.toFixed(2);
  if (kind === "won") return `${Math.round(v).toLocaleString("ko-KR")}원`;
  if (kind === "bars") return `${Number.isInteger(v) ? v.toLocaleString("ko-KR") : v.toFixed(1)}봉`;
  if (kind === "times") return `${v.toFixed(1)}회`;
  return v.toLocaleString("ko-KR");
}

const signed = (v: number, text: string) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${text}`;

function difference(kind: Kind, key: MetricKey, a: number | null, b: number | null): string {
  if (!finite(a) || !finite(b)) return "—";
  const d = key === "mdd" ? a - b : b - a;
  if (kind === "percent") return signed(d, `${Math.abs(d * 100).toFixed(1)}%p`);
  if (kind === "ratio") return signed(d, Math.abs(d).toFixed(2));
  if (kind === "won") return signed(d, `${Math.round(Math.abs(d)).toLocaleString("ko-KR")}원`);
  if (kind === "times") return signed(d, `${Math.abs(d).toFixed(1)}회`);
  return signed(d, Math.abs(d).toLocaleString("ko-KR"));
}

export interface Kpi {
  key: MetricKey;
  label: string;
  text: string;
  value: number | null;
  dir: "up" | "down" | undefined;
}

export function kpis(m: BacktestMetrics): Kpi[] {
  return KPI_KEYS.map((key) => {
    const metric: Metric = CATALOG[key];
    const value = metric.read(m);
    const signedValue = finite(value) ? signedOf(key, value) : 0;
    const dir = key === "total" || key === "cagr" || key === "mdd" ? (signedValue > 0 ? "up" : signedValue < 0 ? "down" : undefined) : undefined;
    return { key, label: key === "sharpe" ? "샤프 · 무위험 0%" : metric.label, text: shown(metric.kind, key, value, key === "win" ? 0 : 1), value, dir };
  });
}

export function metricRows(a: BacktestMetrics, b: BacktestMetrics): Row[] {
  return COMPARED.map((key) => {
    const metric: Metric = CATALOG[key];
    const x = metric.read(a);
    const y = metric.read(b);
    const delta = finite(x) && finite(y) ? y - x : 0;
    const verdict = metric.better === null || delta === 0 || Math.abs(delta) < 1e-12 ? null : (metric.better === "higher") === delta > 0 ? "better" : "worse";
    return { key, label: metric.label, a: shown(metric.kind, key, x), b: shown(metric.kind, key, y), diff: difference(metric.kind, key, x, y), verdict };
  });
}

export interface SheetRow {
  key: MetricKey;
  label: string;
  value: string;
}

export interface SheetGroup {
  key: string;
  label: string;
  rows: SheetRow[];
}

export function metricGroups(m: BacktestMetrics): SheetGroup[] {
  return GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    rows: group.keys.map((key) => {
      const metric: Metric = CATALOG[key];
      return { key, label: metric.label, value: shown(metric.kind, key, metric.read(m)) };
    }),
  }));
}
