import type { BacktestEquityPoint } from "../../api/generated/BacktestEquityPoint";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { SweepAxis } from "../../api/generated/SweepAxis";
import { metricValue, type Grid, type SweepMetric } from "./sensitivity";
import { checksOf, illusionGap, type Check } from "./workbench";

export const VERDICT_THRESHOLDS = {
  oosSplitRatio: 0.7,
  oosKeepOk: 0.6,
  oosKeepWarn: 0.3,
  terrainNearRange: 0.22,
  terrainShareOk: 0.75,
  terrainShareWarn: 0.5,
  costRetentionOk: 0.75,
  costRetentionWarn: 0.5,
  sampleOk: 100,
  sampleWarn: 30,
  focusTopN: 5,
  focusShareOk: 0.35,
  focusShareWarn: 0.6,
  bearLossRatioOk: 0.4,
  bearLossRatioWarn: 0.85,
} as const;

export type SignalKey = "oos" | "terrain" | "cost" | "sample" | "focus" | "bear";
export type SignalTone = "ok" | "warn" | "bad" | "pending";
export type VerdictLight = "ok" | "warn" | "bad";
export type QuadrantKind = "overfit" | "lucky" | "regime" | "edge";

export interface VerdictSignal {
  key: SignalKey;
  title: string;
  tone: SignalTone;
  value: string;
  detail: string;
  ratio: number | null;
  approximate: boolean;
}

export interface TerrainSummary {
  plateauShare: number;
  closeCount: number;
  neighborCount: number;
  bestLabel: string;
}

export interface SegmentSummary {
  splitDate: string;
  isCagr: number;
  isMdd: number;
  oosCagr: number;
  oosMdd: number;
}

export interface VerdictQuadrant {
  kind: QuadrantKind;
  title: string;
  description: string;
  oosGood: boolean;
  terrainGood: boolean;
}

export interface VerdictReport {
  light: VerdictLight;
  headline: string;
  summary: string;
  signals: VerdictSignal[];
  quadrant: VerdictQuadrant | null;
  oosGood: boolean;
  segment: SegmentSummary | null;
  limits: Check[];
}

export const LIGHT_LABEL: Record<VerdictLight, string> = {
  ok: "통과",
  warn: "보류",
  bad: "불가",
};

export const SIGNAL_TONE_LABEL: Record<SignalTone, string> = {
  ok: "좋음",
  warn: "주의",
  bad: "위험",
  pending: "스윕 전",
};

export const QUADRANTS: ReadonlyArray<{ kind: QuadrantKind; oosGood: boolean; terrainGood: boolean; title: string; description: string }> = [
  { kind: "overfit", oosGood: false, terrainGood: false, title: "과최적화", description: "표본 밖에서 무너지고 둘레도 절벽입니다. 파라미터를 줄이고 규칙을 단순화합니다." },
  { kind: "regime", oosGood: false, terrainGood: true, title: "장세가 바뀜", description: "파라미터 지형은 평탄하지만 최근 봉인 구간 장세가 달랐습니다. 장세 필터를 점검합니다." },
  { kind: "lucky", oosGood: true, terrainGood: false, title: "운 좋은 한 점", description: "봉인 구간은 버텼지만 둘레가 절벽입니다. 값이 조금만 어긋나도 흔들릴 수 있습니다." },
  { kind: "edge", oosGood: true, terrainGood: true, title: "우위일 가능성", description: "표본 밖에서도 유지되고 둘레도 고원입니다. 나머지 위험 신호가 없으면 다음 걸음으로 갑니다." },
];

const DAY_MS = 86_400_000;

function parseDayMs(date: string): number {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  return Date.UTC(y, m - 1, d);
}

function segmentStats(points: ReadonlyArray<BacktestEquityPoint>): { cagr: number; mdd: number } {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || first.equity <= 0) return { cagr: 0, mdd: 0 };
  const days = Math.max(1, (parseDayMs(last.date) - parseDayMs(first.date)) / DAY_MS);
  const years = Math.max(days / 365.25, 1 / 52);
  const ratio = Math.max(0.0001, last.equity / first.equity);
  const cagr = Math.pow(ratio, 1 / years) - 1;
  let peak = first.equity;
  let mdd = 0;
  for (const p of points) {
    if (p.equity > peak) peak = p.equity;
    if (peak > 0) {
      const dd = (peak - p.equity) / peak;
      if (dd > mdd) mdd = dd;
    }
  }
  return { cagr, mdd };
}

function maxDrawdownOf(points: ReadonlyArray<BacktestEquityPoint>): number {
  let peak = 0;
  let mdd = 0;
  for (const p of points) {
    if (p.equity > peak) peak = p.equity;
    if (peak > 0) {
      const dd = (peak - p.equity) / peak;
      if (dd > mdd) mdd = dd;
    }
  }
  return mdd;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function terrainOfSweep(grid: Grid, metric: SweepMetric, x: SweepAxis, y: SweepAxis | null): TerrainSummary | null {
  const score = (v: number) => (metric === "mdd" ? -v : v);
  const scored: Array<{ cx: number; cy: number; s: number }> = [];
  grid.forEach((row, cy) =>
    row.forEach((m, cx) => {
      const v = m && metricValue(metric, m);
      if (v !== null && v !== undefined) scored.push({ cx, cy, s: score(v) });
    }),
  );
  if (scored.length < 2) return null;
  const best = scored.reduce((a, b) => (b.s > a.s ? b : a));
  const lo = Math.min(...scored.map((c) => c.s));
  const near = best.s - (best.s - lo) * VERDICT_THRESHOLDS.terrainNearRange;
  const neighbors = scored.filter((c) => (c.cx !== best.cx || c.cy !== best.cy) && Math.abs(c.cx - best.cx) <= 1 && Math.abs(c.cy - best.cy) <= 1);
  if (neighbors.length === 0) return null;
  const closeCount = neighbors.filter((c) => c.s >= near).length;
  const bestLabel = y ? `${x.label} ${x.values[best.cx]} · ${y.label} ${y.values[best.cy]}` : `${x.label} ${x.values[best.cx]}`;
  return {
    plateauShare: closeCount / neighbors.length,
    closeCount,
    neighborCount: neighbors.length,
    bestLabel,
  };
}

function evalOos(result: BacktestResult): { signal: VerdictSignal; segment: SegmentSummary | null } {
  const points = result.equity;
  if (points.length < 4) {
    return {
      signal: {
        key: "oos",
        title: "표본 밖 유지",
        tone: "pending",
        value: "구간 부족",
        detail: "곡선 점이 부족해 검증·봉인 구간을 나누지 못했습니다.",
        ratio: null,
        approximate: true,
      },
      segment: null,
    };
  }
  const split = Math.max(1, Math.min(points.length - 2, Math.floor(points.length * VERDICT_THRESHOLDS.oosSplitRatio)));
  const isStats = segmentStats(points.slice(0, split + 1));
  const oosStats = segmentStats(points.slice(split));
  const segment: SegmentSummary = {
    splitDate: points[split]!.date,
    isCagr: isStats.cagr,
    isMdd: isStats.mdd,
    oosCagr: oosStats.cagr,
    oosMdd: oosStats.mdd,
  };
  const keepRatio = isStats.cagr <= 0 ? (oosStats.cagr > 0 ? 1 : 0) : oosStats.cagr / isStats.cagr;
  const tone: SignalTone =
    keepRatio >= VERDICT_THRESHOLDS.oosKeepOk ? "ok" : keepRatio >= VERDICT_THRESHOLDS.oosKeepWarn ? "warn" : "bad";
  const mddDelta = (oosStats.mdd - isStats.mdd) * 100;
  return {
    signal: {
      key: "oos",
      title: "표본 밖 유지",
      tone,
      value: `유지 ${Math.round(clamp01(keepRatio) * 100)}%`,
      detail: `검증 CAGR ${pct(isStats.cagr)} → 봉인 ${pct(oosStats.cagr)} · MDD ${mddDelta >= 0 ? "+" : "−"}${Math.abs(mddDelta).toFixed(1)}%p (솎인 곡선 70/30 근사)`,
      ratio: clamp01(keepRatio),
      approximate: true,
    },
    segment,
  };
}

function evalTerrain(terrain: TerrainSummary | null): VerdictSignal {
  if (!terrain) {
    return {
      key: "terrain",
      title: "파라미터 지형",
      tone: "pending",
      value: "스윕 전",
      detail: "감도 지도에서 스윕을 실행하면 최고 칸 둘레의 고원 비율을 잽니다.",
      ratio: null,
      approximate: false,
    };
  }
  const share = terrain.plateauShare;
  const tone: SignalTone =
    share >= VERDICT_THRESHOLDS.terrainShareOk ? "ok" : share >= VERDICT_THRESHOLDS.terrainShareWarn ? "warn" : "bad";
  return {
    key: "terrain",
    title: "파라미터 지형",
    tone,
    value: `고원 ${Math.round(share * 100)}%`,
    detail: `둘레 ${terrain.neighborCount}칸 중 ${terrain.closeCount}칸이 범위 22% 안 (${terrain.bestLabel})`,
    ratio: clamp01(share),
    approximate: false,
  };
}

function evalCost(result: BacktestResult): VerdictSignal {
  const gapPct = illusionGap(result);
  if (gapPct === null) {
    return {
      key: "cost",
      title: "비용 내성",
      tone: "pending",
      value: "자료 없음",
      detail: "환상 곡선이 없어 비용 내성을 계산하지 못했습니다.",
      ratio: null,
      approximate: true,
    };
  }
  const realRet = result.metrics.totalReturn;
  const ghostRet = realRet + gapPct / 100;
  const retention = gapPct <= 0 ? 1 : ghostRet <= 0 ? 0 : Math.max(0, realRet / ghostRet);
  const tone: SignalTone =
    retention >= VERDICT_THRESHOLDS.costRetentionOk ? "ok" : retention >= VERDICT_THRESHOLDS.costRetentionWarn ? "warn" : "bad";
  return {
    key: "cost",
    title: "비용 내성",
    tone,
    value: `유지 ${Math.round(clamp01(retention) * 100)}%`,
    detail: `환상 곡선 대비 비용·체결 차이 ${gapPct >= 0 ? `${gapPct.toFixed(1)}%p` : `+${Math.abs(gapPct).toFixed(1)}%p`} (v1 근사)`,
    ratio: clamp01(retention),
    approximate: true,
  };
}

function evalSample(result: BacktestResult): VerdictSignal {
  const closed = result.columns.closed;
  const tone: SignalTone =
    closed >= VERDICT_THRESHOLDS.sampleOk ? "ok" : closed >= VERDICT_THRESHOLDS.sampleWarn ? "warn" : "bad";
  return {
    key: "sample",
    title: "표본 크기",
    tone,
    value: `${closed.toLocaleString("ko-KR")}건`,
    detail: `닫힌 거래 ${closed.toLocaleString("ko-KR")}건 (기준 ${VERDICT_THRESHOLDS.sampleOk}건 이상 좋음 · ${VERDICT_THRESHOLDS.sampleWarn}건 미만 위험)`,
    ratio: clamp01(closed / VERDICT_THRESHOLDS.sampleOk),
    approximate: false,
  };
}

function evalFocus(result: BacktestResult): VerdictSignal {
  const wins = result.columns.profit.filter((p) => p > 0).sort((a, b) => b - a);
  if (wins.length === 0) {
    return {
      key: "focus",
      title: "수익 쏠림",
      tone: "bad",
      value: "수익 거래 없음",
      detail: "이익으로 끝난 거래가 없습니다.",
      ratio: 0,
      approximate: false,
    };
  }
  const totalWin = wins.reduce((sum, v) => sum + v, 0);
  const topSum = wins.slice(0, VERDICT_THRESHOLDS.focusTopN).reduce((sum, v) => sum + v, 0);
  const share = totalWin > 0 ? topSum / totalWin : 1;
  const tone: SignalTone =
    share <= VERDICT_THRESHOLDS.focusShareOk ? "ok" : share <= VERDICT_THRESHOLDS.focusShareWarn ? "warn" : "bad";
  return {
    key: "focus",
    title: "수익 쏠림",
    tone,
    value: `상위 ${VERDICT_THRESHOLDS.focusTopN}건 ${Math.round(share * 100)}%`,
    detail: `이익 상위 ${VERDICT_THRESHOLDS.focusTopN}건이 총이익의 ${(share * 100).toFixed(1)}%를 차지합니다.`,
    ratio: clamp01(1 - share),
    approximate: false,
  };
}

function evalBear(result: BacktestResult): VerdictSignal {
  const { regime, profit } = result.columns;
  let bearCount = 0;
  let bearProfit = 0;
  for (let i = 0; i < regime.length; i++) {
    if (regime[i] === -1) {
      bearCount += 1;
      bearProfit += profit[i] ?? 0;
    }
  }
  if (bearCount === 0) {
    return {
      key: "bear",
      title: "하락장 방어",
      tone: "ok",
      value: "하락장 0건",
      detail: "지수 120일선 아래 구간에서는 진입하지 않았습니다.",
      ratio: 1,
      approximate: false,
    };
  }
  const stratLoss = bearProfit < 0 && result.metrics.startEquity > 0 ? Math.abs(bearProfit) / result.metrics.startEquity : 0;
  const benchDrop = result.benchmark ? maxDrawdownOf(result.benchmark.equity) : 0;
  const refDrop = benchDrop > 0.01 ? benchDrop : 0.2;
  const lossRatio = stratLoss <= 0 ? 0 : stratLoss / refDrop;
  const tone: SignalTone =
    lossRatio <= VERDICT_THRESHOLDS.bearLossRatioOk ? "ok" : lossRatio <= VERDICT_THRESHOLDS.bearLossRatioWarn ? "warn" : "bad";
  return {
    key: "bear",
    title: "하락장 방어",
    tone,
    value: stratLoss <= 0 ? "하락장 수익" : `지수 대비 ${Math.round(lossRatio * 100)}%`,
    detail: `지수 120일선 아래 ${bearCount.toLocaleString("ko-KR")}건 손익 ${Math.round(bearProfit).toLocaleString("ko-KR")}원`,
    ratio: clamp01(1 - Math.min(1, lossRatio)),
    approximate: false,
  };
}

export function judgeV1(result: BacktestResult, terrain: TerrainSummary | null = null): VerdictReport {
  const { signal: oos, segment } = evalOos(result);
  const terrainSignal = evalTerrain(terrain);
  const cost = evalCost(result);
  const sample = evalSample(result);
  const focus = evalFocus(result);
  const bear = evalBear(result);
  const signals: VerdictSignal[] = [oos, terrainSignal, cost, sample, focus, bear];

  const bads = signals.filter((s) => s.tone === "bad");
  const warns = signals.filter((s) => s.tone === "warn");
  const light: VerdictLight = bads.length > 0 ? "bad" : warns.length > 0 ? "warn" : "ok";

  const oosGood = oos.tone === "ok";
  const quadrant =
    oos.tone !== "pending" && terrainSignal.tone !== "pending"
      ? QUADRANTS.find((q) => q.oosGood === oosGood && q.terrainGood === (terrainSignal.tone === "ok")) ?? null
      : null;

  const nonOk = [...bads, ...warns];
  const headline =
    light === "ok"
      ? "통과 — 다음 걸음으로 넘어가도 됩니다"
      : light === "warn"
        ? `보류 — 주의 신호 ${warns.length}개를 먼저 점검합니다`
        : quadrant && quadrant.kind !== "edge"
          ? `불가 — ${quadrant.title}입니다`
          : `불가 — 위험 신호 ${bads.length}개`;

  const summary =
    nonOk.length > 0
      ? nonOk.map((s) => `${s.title} ${SIGNAL_TONE_LABEL[s.tone]}(${s.value})`).join(" · ")
      : "평가가 끝난 신호가 모두 좋음입니다. 자료 한계는 검증 탭에서 함께 확인합니다.";

  return {
    light,
    headline,
    summary,
    signals,
    quadrant,
    oosGood,
    segment,
    limits: checksOf(result),
  };
}
