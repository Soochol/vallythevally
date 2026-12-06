import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { ProgramSeriesPage } from "../../api/generated/ProgramSeriesPage";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../../api/generated/TickCvdPage";
import {
  CONSENSUS_AXIS_META,
  type ConsensusAxisKey,
  type ConsensusAxisPoint,
  type PhoneDirection,
  SPOOFING_COST_LABEL,
  type SpoofingCostTier,
} from "../phone-ui";

export type SpoofingCost = SpoofingCostTier;
export { SPOOFING_COST_LABEL };

export interface FlowAxisAvailable {
  readonly kind: "available";
  readonly key: ConsensusAxisKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly colorVar: string;
  readonly cost: SpoofingCost;
  readonly direction: PhoneDirection;
  readonly strength: number;
  readonly normalizedValue: number;
  readonly valueText: string;
  readonly evidence: string;
  readonly strip: readonly (number | null)[];
}

export interface FlowAxisMissing {
  readonly kind: "missing";
  readonly key: ConsensusAxisKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly colorVar: string;
  readonly cost: SpoofingCost;
  readonly reason: string;
  readonly strip: readonly (number | null)[];
}

export type FlowAxisState = FlowAxisAvailable | FlowAxisMissing;

export interface StockFlowInput {
  readonly tickCvd: TickCvdPage | null | undefined;
  readonly program: ProgramSeriesPage | null | undefined;
  readonly foreignBroker: ForeignBrokerSeriesPage | null | undefined;
  readonly etf: EtfStockHolders | null | undefined;
  readonly tapeVelocity: TapeVelocityPage | null | undefined;
}

export interface StockFlowModel {
  readonly axes: readonly FlowAxisState[];
  readonly availableCount: number;
  readonly totalCount: 5;
  readonly buyCount: number;
  readonly sellCount: number;
  readonly consensusAxes: readonly ConsensusAxisPoint[];
}

export const STRIP_BUCKETS = 30;

const EMPTY_STRIP: readonly (number | null)[] = Array.from({ length: STRIP_BUCKETS }, () => null);

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

function directionFromSigned(value: number, epsilon = 0.001): PhoneDirection {
  if (!Number.isFinite(value) || Math.abs(value) <= epsilon) return "flat";
  return value > 0 ? "up" : "down";
}

function formatSignedEokFromMillion(millionWon: number): string {
  const eok = millionWon / 100;
  const sign = eok > 0 ? "+" : eok < 0 ? "-" : "";
  const abs = Math.abs(eok);
  const digits = abs >= 100 ? 0 : 1;
  return `${sign}${abs.toFixed(digits)}억`;
}

function formatSignedShares(shares: number): string {
  const rounded = Math.round(shares);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  return `${sign}${Math.abs(rounded).toLocaleString("ko-KR")}주`;
}

function normalizeSeriesStrip(values: readonly number[]): readonly (number | null)[] {
  const tail = values.slice(-STRIP_BUCKETS);
  const maxAbs = Math.max(0, ...tail.map((value) => Math.abs(value)));
  const padded = Array.from({ length: STRIP_BUCKETS }, (_, index): number | null => {
    const offset = index - (STRIP_BUCKETS - tail.length);
    if (offset < 0) return null;
    const raw = tail[offset]!;
    if (!Number.isFinite(raw)) return null;
    if (maxAbs <= 0) return 0;
    return clampUnit(raw / maxAbs);
  });
  return padded;
}

function buildWhaleAxis(page: TickCvdPage | null | undefined): FlowAxisState {
  const meta = {
    key: CONSENSUS_AXIS_META.whale.key,
    label: "고래 체결",
    shortLabel: CONSENSUS_AXIS_META.whale.shortLabel,
    colorVar: CONSENSUS_AXIS_META.whale.colorVar,
    cost: CONSENSUS_AXIS_META.whale.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "체결 자료 없음", strip: EMPTY_STRIP };
  }
  const recent = page.points.slice(-STRIP_BUCKETS);
  const values = recent.map((point) => point.whaleNetMillionWon);
  const totalMillion = values.reduce((sum, item) => sum + item, 0);
  const absSum = values.reduce((sum, item) => sum + Math.abs(item), 0);
  const normalized = absSum > 0 ? clampUnit(totalMillion / absSum) : 0;
  const dir = directionFromSigned(totalMillion, 0.5);
  const action = dir === "up" ? "순매수" : dir === "down" ? "순매도" : "균형";
  return {
    ...meta,
    kind: "available",
    direction: dir,
    strength: Math.abs(normalized),
    normalizedValue: normalized,
    valueText: formatSignedEokFromMillion(totalMillion),
    evidence: `최근 ${recent.length}분 ${action} ${formatSignedEokFromMillion(totalMillion)}`,
    strip: normalizeSeriesStrip(values),
  };
}

function buildProgramAxis(page: ProgramSeriesPage | null | undefined): FlowAxisState {
  const meta = {
    key: CONSENSUS_AXIS_META.program.key,
    label: CONSENSUS_AXIS_META.program.label,
    shortLabel: CONSENSUS_AXIS_META.program.shortLabel,
    colorVar: CONSENSUS_AXIS_META.program.colorVar,
    cost: CONSENSUS_AXIS_META.program.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "프로그램 자료 없음", strip: EMPTY_STRIP };
  }
  const recent = page.points.slice(-STRIP_BUCKETS);
  const values = recent.map((point) => point.netBuyAmountMillionWon);
  const totalMillion = values.reduce((sum, item) => sum + item, 0);
  const absSum = values.reduce((sum, item) => sum + Math.abs(item), 0);
  const normalized = absSum > 0 ? clampUnit(totalMillion / absSum) : 0;
  const dir = directionFromSigned(totalMillion, 0.5);
  const latestShare = recent.at(-1)?.programSharePct ?? null;
  const sharePart = latestShare !== null ? ` · 비중 ${latestShare.toFixed(1)}%` : "";
  const action = dir === "up" ? "순매수" : dir === "down" ? "순매도" : "균형";
  return {
    ...meta,
    kind: "available",
    direction: dir,
    strength: Math.abs(normalized),
    normalizedValue: normalized,
    valueText: formatSignedEokFromMillion(totalMillion),
    evidence: `최근 ${recent.length}분 ${action} ${formatSignedEokFromMillion(totalMillion)}${sharePart}`,
    strip: normalizeSeriesStrip(values),
  };
}

function buildBrokerAxis(page: ForeignBrokerSeriesPage | null | undefined): FlowAxisState {
  const meta = {
    key: CONSENSUS_AXIS_META.broker.key,
    label: CONSENSUS_AXIS_META.broker.label,
    shortLabel: CONSENSUS_AXIS_META.broker.shortLabel,
    colorVar: CONSENSUS_AXIS_META.broker.colorVar,
    cost: CONSENSUS_AXIS_META.broker.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "창구 자료 없음", strip: EMPTY_STRIP };
  }
  const recent = page.points.slice(-STRIP_BUCKETS);
  const values = recent.map((point) => point.foreignEstNetQty ?? point.top5ForeignNetQty);
  const totalQty = values.reduce((sum, item) => sum + item, 0);
  const absSum = values.reduce((sum, item) => sum + Math.abs(item), 0);
  const normalized = absSum > 0 ? clampUnit(totalQty / absSum) : 0;
  const dir = directionFromSigned(totalQty, 0.5);
  const action = dir === "up" ? "순매수" : dir === "down" ? "순매도" : "보합";
  return {
    ...meta,
    kind: "available",
    direction: dir,
    strength: Math.abs(normalized),
    normalizedValue: normalized,
    valueText: formatSignedShares(totalQty),
    evidence: `상위 창구 ${recent.length}분 ${action} ${formatSignedShares(totalQty)}`,
    strip: normalizeSeriesStrip(values),
  };
}

function buildEtfAxis(data: EtfStockHolders | null | undefined): FlowAxisState {
  const meta = {
    key: CONSENSUS_AXIS_META.etf.key,
    label: "ETF 매집",
    shortLabel: CONSENSUS_AXIS_META.etf.shortLabel,
    colorVar: CONSENSUS_AXIS_META.etf.colorVar,
    cost: CONSENSUS_AXIS_META.etf.cost,
  };
  if (!data || data.holders.length === 0) {
    return { ...meta, kind: "missing", reason: "편입 ETF 자료 없음", strip: EMPTY_STRIP };
  }
  let inflowCount = 0;
  let outflowCount = 0;
  let weightedFlowWon = 0;
  let absWeightedWon = 0;
  for (const holder of data.holders) {
    const flow = holder.fund.netFlow5dWon;
    if (flow === null || !Number.isFinite(flow)) continue;
    const weight = Math.max(1, holder.weightBps) / 10_000;
    weightedFlowWon += flow * weight;
    absWeightedWon += Math.abs(flow * weight);
    if (flow > 0) inflowCount += 1;
    else if (flow < 0) outflowCount += 1;
  }
  const totalMeasured = inflowCount + outflowCount;
  if (totalMeasured === 0) {
    return { ...meta, kind: "missing", reason: "ETF 유출입 자료 없음", strip: EMPTY_STRIP };
  }
  const normalized = absWeightedWon > 0 ? clampUnit(weightedFlowWon / absWeightedWon) : 0;
  const dir = directionFromSigned(normalized, 0.05);
  const dailyStrip = Array.from({ length: STRIP_BUCKETS }, () => normalized);
  return {
    ...meta,
    kind: "available",
    direction: dir,
    strength: Math.abs(normalized),
    normalizedValue: normalized,
    valueText: `${inflowCount}/${data.holders.length} 유입`,
    evidence: `편입 ETF ${data.holders.length}개 중 ${inflowCount}개 유입 · 일 단위`,
    strip: dailyStrip,
  };
}

function buildPressureAxis(page: TapeVelocityPage | null | undefined): FlowAxisState {
  const meta = {
    key: CONSENSUS_AXIS_META.pressure.key,
    label: CONSENSUS_AXIS_META.pressure.label,
    shortLabel: CONSENSUS_AXIS_META.pressure.shortLabel,
    colorVar: CONSENSUS_AXIS_META.pressure.colorVar,
    cost: CONSENSUS_AXIS_META.pressure.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "체결 압력 자료 없음", strip: EMPTY_STRIP };
  }
  const recent = page.points.slice(-STRIP_BUCKETS);
  const deltas = recent.map((point) => (point.buyRatioPct - 50) / 50);
  const avgBuyRatio = recent.reduce((sum, point) => sum + point.buyRatioPct, 0) / recent.length;
  const normalized = clampUnit((avgBuyRatio - 50) / 50);
  const dir = directionFromSigned(avgBuyRatio - 50, 1);
  const latestStrength = recent.at(-1)?.strength;
  const strengthText =
    latestStrength !== undefined && Number.isFinite(latestStrength)
      ? ` · 체결강도 ${latestStrength.toFixed(0)}`
      : "";
  return {
    ...meta,
    kind: "available",
    direction: dir,
    strength: Math.abs(normalized),
    normalizedValue: normalized,
    valueText: `${avgBuyRatio.toFixed(0)}%`,
    evidence: `매수 비중 ${avgBuyRatio.toFixed(0)}%${strengthText}`,
    strip: normalizeSeriesStrip(deltas),
  };
}

export function buildStockFlowModel(input: StockFlowInput): StockFlowModel {
  const axes: readonly FlowAxisState[] = [
    buildWhaleAxis(input.tickCvd),
    buildProgramAxis(input.program),
    buildBrokerAxis(input.foreignBroker),
    buildEtfAxis(input.etf),
    buildPressureAxis(input.tapeVelocity),
  ];

  let availableCount = 0;
  let buyCount = 0;
  let sellCount = 0;
  const consensusAxes: ConsensusAxisPoint[] = [];

  for (const axis of axes) {
    if (axis.kind === "available") {
      availableCount += 1;
      if (axis.direction === "up") buyCount += 1;
      else if (axis.direction === "down") sellCount += 1;
      consensusAxes.push({
        key: axis.key,
        label: axis.label,
        direction: axis.direction,
        strength: axis.strength,
      });
    } else {
      consensusAxes.push({
        key: axis.key,
        label: axis.label,
        direction: "flat",
        strength: 0,
      });
    }
  }

  return {
    axes,
    availableCount,
    totalCount: 5,
    buyCount,
    sellCount,
    consensusAxes,
  };
}
