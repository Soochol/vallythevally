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

export function indexedByDate(curve: ReadonlyArray<{ date: string; equity: number }>, start: number): Map<string, number> {
  return new Map(curve.map((p) => [p.date, (p.equity / start) * 100]));
}

export function alignEquity(a: BacktestResult, b: BacktestResult): Aligned {
  const left = indexedByDate(a.equity, a.metrics.startEquity);
  const right = indexedByDate(b.equity, b.metrics.startEquity);
  const dates = [...new Set([...left.keys(), ...right.keys()])].sort();
  return { dates, a: dates.map((d) => left.get(d) ?? null), b: dates.map((d) => right.get(d) ?? null) };
}

type Kind = "percent" | "ratio" | "count" | "won" | "bars" | "times";

interface Metric {
  label: string;
  kpiLabel?: string;
  kind: Kind;
  digits?: number;
  missing?: (m: BacktestMetrics) => string;
  better: "higher" | "lower" | null;
  read: (m: BacktestMetrics) => number | null;
}

const CATALOG = {
  total: { label: "총수익률", kind: "percent", better: "higher", read: (m) => m.totalReturn },
  cagr: { label: "한 해 수익률", kind: "percent", better: "higher", read: (m) => m.cagr },
  monthWin: { label: "월 승률", kind: "percent", better: "higher", read: (m) => m.monthlyWinRate },
  start: { label: "시작 자산", kind: "won", better: null, read: (m) => m.startEquity },
  end: { label: "끝 자산", kind: "won", better: "higher", read: (m) => m.endEquity },
  mdd: { label: "MDD", kind: "percent", better: "lower", read: (m) => m.maxDrawdown },
  underwater: { label: "최장 낙폭 기간", kind: "bars", better: "lower", read: (m) => m.longestDrawdownBars },
  recovery: { label: "MDD 회복 기간", kind: "bars", missing: (m) => (m.maxDrawdown > 0 ? "회복 못 함" : "낙폭 없음"), better: "lower", read: (m) => m.recoveryBars },
  volatility: { label: "연 변동성", kind: "percent", better: "lower", read: (m) => m.volatility },
  sharpe: { label: "샤프", kpiLabel: "샤프 · 무위험 0%", kind: "ratio", better: "higher", read: (m) => m.sharpe },
  sortino: { label: "소르티노", kind: "ratio", better: "higher", read: (m) => m.sortino },
  calmar: { label: "Calmar", kind: "ratio", better: "higher", read: (m) => m.calmar },
  trades: { label: "거래 수", kind: "count", better: null, read: (m) => m.positions },
  win: { label: "승률", kind: "percent", digits: 0, better: "higher", read: (m) => m.positionWinRate },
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

type MetricKey = keyof typeof CATALOG;

const metricOf = (key: MetricKey): Metric => CATALOG[key];

const COMPARED: MetricKey[] = ["total", "cagr", "mdd", "sharpe", "sortino", "calmar", "volatility", "win", "payoff", "pf", "expectancy", "trades"];

const KPI_KEYS: MetricKey[] = ["total", "cagr", "mdd", "sharpe", "calmar", "pf", "win", "trades"];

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

const signed = (v: number, text: string) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${text}`;

export const formatPercent = (v: number | null, digits = 1) => (finite(v) ? `${(v * 100).toFixed(digits).replace("-", "−")}%` : "—");

export const formatRatio = (v: number | null) => (finite(v) ? v.toFixed(2).replace("-", "−") : "—");

export const formatSignedPercent = (v: number | null) => (finite(v) ? signed(Number((v * 100).toFixed(2)), `${Math.abs(v * 100).toFixed(2)}%`) : "—");

export const formatPoints = (v: number) => signed(v, `${Math.abs(v * 100).toFixed(1)}%p`);

export function direction(v: number | null): "up" | "down" | undefined {
  if (!finite(v) || v === 0) return undefined;
  return v > 0 ? "up" : "down";
}

const signedOf = (key: MetricKey, v: number) => (key === "mdd" ? -v : v);

function shown(key: MetricKey, m: BacktestMetrics, digits = 1): string {
  const { kind, missing, read } = metricOf(key);
  const v = read(m);
  if (!finite(v)) return missing?.(m) ?? "—";
  if (kind === "percent") return formatPercent(signedOf(key, v), digits);
  if (kind === "ratio") return formatRatio(v);
  if (kind === "won") return `${Math.round(v).toLocaleString("ko-KR")}원`;
  if (kind === "bars") return `${Number.isInteger(v) ? v.toLocaleString("ko-KR") : v.toFixed(1)}봉`;
  if (kind === "times") return `${v.toFixed(1)}회`;
  return v.toLocaleString("ko-KR");
}

function atShownPrecision(kind: Kind, v: number, digits = 1): number {
  const at = (places: number, scale = 1) => Number((v * scale).toFixed(places)) / scale;
  if (kind === "percent") return at(digits, 100);
  if (kind === "ratio") return at(2);
  if (kind === "won") return Math.round(v);
  if (kind === "times" || kind === "bars") return at(1);
  return v;
}

function difference(kind: Kind, key: MetricKey, a: number | null, b: number | null): string {
  if (!finite(a) || !finite(b)) return "—";
  const d = key === "mdd" ? a - b : b - a;
  if (kind === "percent") return formatPoints(d);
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

const DIRECTED: ReadonlySet<MetricKey> = new Set(["total", "cagr", "mdd"]);

function directionOf(key: MetricKey, value: number | null): Kpi["dir"] {
  return DIRECTED.has(key) && finite(value) ? direction(signedOf(key, value)) : undefined;
}

export function kpis(m: BacktestMetrics): Kpi[] {
  return KPI_KEYS.map((key) => {
    const metric = metricOf(key);
    const value = metric.read(m);
    return { key, label: metric.kpiLabel ?? metric.label, text: shown(key, m, metric.digits), value, dir: directionOf(key, value) };
  });
}

export interface KpiChange {
  text: string;
  verdict: "better" | "worse" | null;
}

export function kpiChanges(before: BacktestMetrics, after: BacktestMetrics): Map<MetricKey, KpiChange> {
  const changes = new Map<MetricKey, KpiChange>();
  for (const key of KPI_KEYS) {
    const metric = metricOf(key);
    const x = metric.read(before);
    const y = metric.read(after);
    if (!finite(x) || !finite(y)) continue;
    const from = atShownPrecision(metric.kind, x, metric.digits);
    const to = atShownPrecision(metric.kind, y, metric.digits);
    if (from === to) continue;
    const verdict = metric.better === null ? null : (metric.better === "higher") === to > from ? "better" : "worse";
    const shownRise = key === "mdd" ? to < from : to > from;
    changes.set(key, { text: `${shownRise ? "▲" : "▼"} ${difference(metric.kind, key, from, to)}`, verdict });
  }
  return changes;
}

export function metricRows(a: BacktestMetrics, b: BacktestMetrics): Row[] {
  return COMPARED.map((key) => {
    const metric = metricOf(key);
    const x = metric.read(a);
    const y = metric.read(b);
    const delta = finite(x) && finite(y) ? y - x : 0;
    const verdict = metric.better === null || delta === 0 || Math.abs(delta) < 1e-12 ? null : (metric.better === "higher") === delta > 0 ? "better" : "worse";
    return { key, label: metric.label, a: shown(key, a), b: shown(key, b), diff: difference(metric.kind, key, x, y), verdict };
  });
}

interface SheetRow {
  key: string;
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
    rows: group.keys.map((key) => ({ key, label: metricOf(key).label, value: shown(key, m) })),
  }));
}
