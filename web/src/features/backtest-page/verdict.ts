import type { BacktestEquityPoint } from "../../api/generated/BacktestEquityPoint";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { BacktestNeighbor } from "../../api/generated/BacktestNeighbor";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestVerdict } from "../../api/generated/BacktestVerdict";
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

export type ServerVerdictState =
  | { status: "loading" }
  | { status: "ready"; data: BacktestVerdict }
  | { status: "error"; message: string };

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

export interface NeighborCell {
  dx: number;
  dy: number;
  value: number | null;
  isCenter: boolean;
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
  neighbors: NeighborCell[] | null;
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
  pending: "확인 전",
};

export const QUADRANTS: ReadonlyArray<{ kind: QuadrantKind; oosGood: boolean; terrainGood: boolean; title: string; description: string }> = [
  { kind: "overfit", oosGood: false, terrainGood: false, title: "과최적화", description: "떼어 둔 구간에서 무너졌고 숫자를 조금만 바꿔도 결과가 달라집니다. 숫자를 줄이고 규칙을 단순하게 해 보세요." },
  { kind: "regime", oosGood: false, terrainGood: true, title: "장세가 바뀜", description: "숫자를 바꿔도 비슷하지만 최근 시장은 달랐습니다. 시장 흐름을 거르는 조건을 살펴보세요." },
  { kind: "lucky", oosGood: true, terrainGood: false, title: "운 좋은 한 점", description: "떼어 둔 구간은 버텼지만 숫자가 조금만 달라져도 결과가 흔들립니다." },
  { kind: "edge", oosGood: true, terrainGood: true, title: "우위일 가능성", description: "지난 자료에 우연히 맞았을 가능성은 낮은 편입니다. 앞으로도 번다는 뜻은 아닙니다." },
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
  return `${(value * 100).toFixed(1).replace("-", "−")}%`;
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

export function terrainOfNeighbors(inSample: BacktestMetrics, neighbors: ReadonlyArray<BacktestNeighbor>): TerrainSummary | null {
  if (neighbors.length === 0) return null;
  const useCagr = inSample.cagr !== null && neighbors.every((n) => n.inSample.cagr !== null);
  const rateOf = (m: BacktestMetrics) => (useCagr ? m.cagr! : m.totalReturn);
  const center = rateOf(inSample);
  const tol = Math.max(Math.abs(center) * VERDICT_THRESHOLDS.terrainNearRange, 0.02);
  const threshold = center - tol;
  const scores = neighbors.map((n) => rateOf(n.inSample));
  const closeCount = scores.filter((s) => s >= threshold).length;
  const lo = Math.min(...scores);
  const hi = Math.max(...scores);
  return {
    plateauShare: closeCount / neighbors.length,
    closeCount,
    neighborCount: neighbors.length,
    bestLabel: `검증 구간 ${pct(lo)} ~ ${pct(hi)}`,
  };
}

function neighborCellsOf(inSample: BacktestMetrics, neighbors: ReadonlyArray<BacktestNeighbor>): NeighborCell[] | null {
  if (neighbors.length === 0) return null;
  const useCagr = inSample.cagr !== null && neighbors.every((n) => n.inSample.cagr !== null);
  const rateOf = (m: BacktestMetrics) => (useCagr ? m.cagr! : m.totalReturn);
  const hasY = neighbors.some((n) => n.dy !== 0);
  const ys = hasY ? [-1, 0, 1] : [0];
  const xs = [-1, 0, 1];
  const byCoord = new Map(neighbors.map((n) => [`${n.dx},${n.dy}`, rateOf(n.inSample)]));
  const cells: NeighborCell[] = [];
  for (const dy of ys) {
    for (const dx of xs) {
      const isCenter = dx === 0 && dy === 0;
      const value = isCenter ? rateOf(inSample) : (byCoord.get(`${dx},${dy}`) ?? null);
      cells.push({ dx, dy, value, isCenter });
    }
  }
  return cells;
}

function evalOosApprox(result: BacktestResult): { signal: VerdictSignal; segment: SegmentSummary | null } {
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
      detail: `검증 한 해 ${pct(isStats.cagr)} → 봉인 ${pct(oosStats.cagr)} · MDD ${mddDelta >= 0 ? "+" : "−"}${Math.abs(mddDelta).toFixed(1)}%p (분봉 곡선 70/30 근사)`,
      ratio: clamp01(keepRatio),
      approximate: true,
    },
    segment,
  };
}

function evalOos(result: BacktestResult, server: ServerVerdictState | null): { signal: VerdictSignal; segment: SegmentSummary | null } {
  if (server === null) return evalOosApprox(result);
  if (server.status === "loading") {
    return {
      signal: {
        key: "oos",
        title: "표본 밖 유지",
        tone: "pending",
        value: "계산 중",
        detail: "서버에서 검증·봉인 구간을 계산하고 있습니다.",
        ratio: null,
        approximate: false,
      },
      segment: null,
    };
  }
  if (server.status === "error") {
    return {
      signal: {
        key: "oos",
        title: "표본 밖 유지",
        tone: "pending",
        value: "분할 불가",
        detail: server.message,
        ratio: null,
        approximate: false,
      },
      segment: null,
    };
  }
  const { splitDay, inSample, outOfSample } = server.data;
  const useCagr = inSample.cagr !== null && outOfSample.cagr !== null;
  const isRate = useCagr ? inSample.cagr! : inSample.totalReturn;
  const oosRate = useCagr ? outOfSample.cagr! : outOfSample.totalReturn;
  const rateLabel = useCagr ? "한 해 수익률" : "수익률";
  const keepRatio = isRate <= 0 ? (oosRate > 0 ? 1 : 0) : oosRate / isRate;
  const tone: SignalTone =
    keepRatio >= VERDICT_THRESHOLDS.oosKeepOk ? "ok" : keepRatio >= VERDICT_THRESHOLDS.oosKeepWarn ? "warn" : "bad";
  const mddDelta = (outOfSample.maxDrawdown - inSample.maxDrawdown) * 100;
  return {
    signal: {
      key: "oos",
      title: "표본 밖 유지",
      tone,
      value: `유지 ${Math.round(clamp01(keepRatio) * 100)}%`,
      detail: `${splitDay} 분할 · 검증 ${rateLabel} ${pct(isRate)} (${inSample.trades.toLocaleString("ko-KR")}건) → 봉인 ${pct(oosRate)} (${outOfSample.trades.toLocaleString("ko-KR")}건) · MDD ${mddDelta >= 0 ? "+" : "−"}${Math.abs(mddDelta).toFixed(1)}%p`,
      ratio: clamp01(keepRatio),
      approximate: false,
    },
    segment: {
      splitDate: splitDay,
      isCagr: isRate,
      isMdd: inSample.maxDrawdown,
      oosCagr: oosRate,
      oosMdd: outOfSample.maxDrawdown,
    },
  };
}

function evalTerrain(sweepTerrain: TerrainSummary | null, server: ServerVerdictState | null): { signal: VerdictSignal; neighbors: NeighborCell[] | null } {
  if (sweepTerrain) {
    const share = sweepTerrain.plateauShare;
    const tone: SignalTone =
      share >= VERDICT_THRESHOLDS.terrainShareOk ? "ok" : share >= VERDICT_THRESHOLDS.terrainShareWarn ? "warn" : "bad";
    const neighbors = server?.status === "ready" ? neighborCellsOf(server.data.inSample, server.data.neighbors) : null;
    return {
      signal: {
        key: "terrain",
        title: "파라미터 지형",
        tone,
        value: `고원 ${Math.round(share * 100)}%`,
        detail: `둘레 ${sweepTerrain.neighborCount}칸 중 ${sweepTerrain.closeCount}칸이 범위 22% 안 (${sweepTerrain.bestLabel})`,
        ratio: clamp01(share),
        approximate: false,
      },
      neighbors,
    };
  }
  if (server?.status === "loading") {
    return {
      signal: {
        key: "terrain",
        title: "파라미터 지형",
        tone: "pending",
        value: "계산 중",
        detail: "현재 파라미터 둘레 8칸을 검증 구간에서 계산하고 있습니다.",
        ratio: null,
        approximate: false,
      },
      neighbors: null,
    };
  }
  if (server?.status === "ready") {
    const summary = terrainOfNeighbors(server.data.inSample, server.data.neighbors);
    if (!summary) {
      return {
        signal: {
          key: "terrain",
          title: "파라미터 지형",
          tone: "pending",
          value: "파라미터 없음",
          detail: "param()이 없어 둘레 파라미터 지형을 재지 않았습니다.",
          ratio: null,
          approximate: false,
        },
        neighbors: null,
      };
    }
    const share = summary.plateauShare;
    const tone: SignalTone =
      share >= VERDICT_THRESHOLDS.terrainShareOk ? "ok" : share >= VERDICT_THRESHOLDS.terrainShareWarn ? "warn" : "bad";
    return {
      signal: {
        key: "terrain",
        title: "파라미터 지형",
        tone,
        value: `고원 ${Math.round(share * 100)}%`,
        detail: `둘레 ${summary.neighborCount}칸 중 ${summary.closeCount}칸 유지 (${summary.bestLabel})`,
        ratio: clamp01(share),
        approximate: false,
      },
      neighbors: neighborCellsOf(server.data.inSample, server.data.neighbors),
    };
  }
  return {
    signal: {
      key: "terrain",
      title: "파라미터 지형",
      tone: "pending",
      value: "스윕 전",
      detail: "감도 지도에서 스윕을 실행하면 최고 칸 둘레의 고원 비율을 잽니다.",
      ratio: null,
      approximate: false,
    },
    neighbors: null,
  };
}

function evalCostApprox(result: BacktestResult): VerdictSignal {
  const gapPct = illusionGap(result);
  if (gapPct === null) {
    return {
      key: "cost",
      title: "비용 내성",
      tone: "pending",
      value: "자료 없음",
      detail: "비용을 끈 곡선이 없어 비용 내성을 계산하지 못했습니다.",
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
    detail: `비용을 끈 곡선 대비 비용·체결 차이 ${gapPct >= 0 ? `${gapPct.toFixed(1)}%p` : `+${Math.abs(gapPct).toFixed(1)}%p`} (분봉 근사)`,
    ratio: clamp01(retention),
    approximate: true,
  };
}

function evalCost(result: BacktestResult, server: ServerVerdictState | null): VerdictSignal {
  if (server === null) return evalCostApprox(result);
  if (server.status === "loading") {
    return {
      key: "cost",
      title: "비용 내성",
      tone: "pending",
      value: "계산 중",
      detail: "비용·슬리피지 2배 시뮬레이션을 계산하고 있습니다.",
      ratio: null,
      approximate: false,
    };
  }
  if (server.status === "error") {
    return {
      key: "cost",
      title: "비용 내성",
      tone: "pending",
      value: "계산 불가",
      detail: "판정 계산에 실패해 비용 2배 결과를 받지 못했습니다.",
      ratio: null,
      approximate: false,
    };
  }
  const { stressed } = server.data;
  const useCagr = result.metrics.cagr !== null && stressed.cagr !== null;
  const baseRate = useCagr ? result.metrics.cagr! : result.metrics.totalReturn;
  const stressedRate = useCagr ? stressed.cagr! : stressed.totalReturn;
  const rateLabel = useCagr ? "한 해 수익률" : "수익률";
  const retention = baseRate <= 0 ? (stressedRate > 0 ? 1 : 0) : Math.max(0, stressedRate / baseRate);
  const tone: SignalTone =
    retention >= VERDICT_THRESHOLDS.costRetentionOk ? "ok" : retention >= VERDICT_THRESHOLDS.costRetentionWarn ? "warn" : "bad";
  return {
    key: "cost",
    title: "비용 내성",
    tone,
    value: `유지 ${Math.round(clamp01(retention) * 100)}%`,
    detail: `비용·슬리피지 2배 시 ${rateLabel} ${pct(baseRate)} → ${pct(stressedRate)} · MDD ${pct(stressed.maxDrawdown)}`,
    ratio: clamp01(retention),
    approximate: false,
  };
}

export const nothingSold = (result: BacktestResult) => result.tradeCount > 0 && result.columns.closed === 0;

const unsold = (key: SignalKey, title: string): VerdictSignal => ({ key, title, tone: "pending", value: "판 거래 없음", detail: "산 종목을 아직 하나도 팔지 않았습니다.", ratio: null, approximate: false });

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
  let bullCount = 0;
  let unknownCount = 0;
  let bearProfit = 0;
  for (let i = 0; i < regime.length; i++) {
    const state = regime[i];
    if (state === -1) {
      bearCount += 1;
      bearProfit += profit[i] ?? 0;
    } else if (state === 1) {
      bullCount += 1;
    } else {
      unknownCount += 1;
    }
  }
  const knownCount = bearCount + bullCount;
  if (knownCount === 0) {
    const noTrades = regime.length === 0;
    return {
      key: "bear",
      title: "하락장 방어",
      tone: "pending",
      value: noTrades ? "거래 없음" : "지수 결측",
      detail: noTrades
        ? "닫힌 거래가 없어 하락장 방어를 판정할 수 없습니다."
        : "지수 120일선 자료가 없어 하락장 진입 여부를 판정할 수 없습니다.",
      ratio: null,
      approximate: false,
    };
  }
  if (bearCount === 0) {
    return {
      key: "bear",
      title: "하락장 방어",
      tone: "ok",
      value: "하락장 0건",
      detail:
        unknownCount > 0
          ? `지수 120일선 아래 구간에서는 진입하지 않았습니다 (장세 미확인 ${unknownCount.toLocaleString("ko-KR")}건 제외).`
          : "지수 120일선 아래 구간에서는 진입하지 않았습니다.",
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

export function judgeVerdict(result: BacktestResult, server: ServerVerdictState | null = null, terrain: TerrainSummary | null = null): VerdictReport {
  const { signal: oos, segment } = evalOos(result, server);
  const { signal: terrainSignal, neighbors } = evalTerrain(terrain, server);
  const cost = evalCost(result, server);
  const open = nothingSold(result);
  const sample = open ? unsold("sample", "표본 크기") : evalSample(result);
  const focus = open ? unsold("focus", "수익 쏠림") : evalFocus(result);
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
    neighbors,
    limits: checksOf(result),
  };
}
