import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { ForeignBrokerSeriesPoint } from "../../api/generated/ForeignBrokerSeriesPoint";
import type { Period } from "../../api/generated/Period";
import type { ProgramSeriesPage } from "../../api/generated/ProgramSeriesPage";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../../api/generated/TickCvdPage";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDateOf } from "../../chart/barJump";
import { isIntraday } from "../../chart/time";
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

function roundedDisplayEok(millionWon: number): number {
  if (!Number.isFinite(millionWon)) return 0;
  const eok = millionWon / 100;
  const abs = Math.abs(eok);
  const digits = abs >= 100 ? 0 : 1;
  const rounded = Number(abs.toFixed(digits));
  if (rounded === 0) return 0;
  return eok > 0 ? rounded : -rounded;
}

function formatSignedEokFromMillion(millionWon: number): string {
  const display = roundedDisplayEok(millionWon);
  const abs = Math.abs(display);
  const digits = abs >= 100 ? 0 : 1;
  const sign = display > 0 ? "+" : display < 0 ? "-" : "";
  return `${sign}${abs.toFixed(digits)}억`;
}

function periodStepSeconds(period: Period): number {
  switch (period) {
    case "1m":
      return 60;
    case "3m":
      return 180;
    case "5m":
      return 300;
    case "10m":
      return 600;
    case "15m":
      return 900;
    case "30m":
      return 1_800;
    case "60m":
      return 3_600;
    default:
      return 60;
  }
}

interface TimedValue {
  readonly t: UnixSeconds;
  readonly value: number;
}

interface FlowWindowResult {
  readonly values: readonly number[];
  readonly strip: readonly (number | null)[];
  readonly spanCount: number;
}

function dedupeSortedByTime<T extends { readonly t: UnixSeconds }>(points: readonly T[]): readonly T[] {
  const byTime = new Map<UnixSeconds, T>();
  for (const pt of points) {
    if (!Number.isFinite(pt.t)) continue;
    byTime.set(pt.t, pt);
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

function diffIntradayCumulative(points: readonly TimedValue[], intraday: boolean): readonly TimedValue[] {
  const deltas: TimedValue[] = [];
  let prevDay: string | null = null;
  let prevCum: number | null = null;
  for (const pt of points) {
    if (!Number.isFinite(pt.t) || !Number.isFinite(pt.value)) continue;
    if (!intraday) {
      deltas.push({ t: pt.t, value: pt.value });
      continue;
    }
    const day = kstDateOf(pt.t);
    const delta = prevDay === day && prevCum !== null ? pt.value - prevCum : pt.value;
    prevDay = day;
    prevCum = pt.value;
    deltas.push({ t: pt.t, value: delta });
  }
  return deltas;
}

function diffForeignBrokerCumulative(points: readonly ForeignBrokerSeriesPoint[]): readonly TimedValue[] {
  const deltas: TimedValue[] = [];
  let prevDay: string | null = null;
  let prevCum: number | null = null;
  let prevKind: "fid267" | "top5" | null = null;
  for (const pt of points) {
    if (!Number.isFinite(pt.t)) continue;
    const hasFid = pt.foreignEstNetQty !== undefined && Number.isFinite(pt.foreignEstNetQty);
    const hasTop5 = Number.isFinite(pt.top5ForeignNetQty);
    if (!hasFid && !hasTop5) continue;
    const day = kstDateOf(pt.t);
    const sameDay = prevDay === day;
    const raw: { readonly cum: number; readonly kind: "fid267" | "top5" } = hasFid
      ? { cum: pt.foreignEstNetQty!, kind: "fid267" }
      : { cum: pt.top5ForeignNetQty, kind: "top5" };
    const resolved: { readonly cum: number; readonly kind: "fid267" | "top5" } =
      sameDay && prevKind === "fid267" && raw.kind === "top5" && prevCum !== null
        ? { cum: prevCum, kind: "fid267" }
        : raw;
    const sourceSwitched = sameDay && prevKind !== null && prevKind !== resolved.kind;
    const delta = sameDay && prevCum !== null ? (sourceSwitched ? 0 : resolved.cum - prevCum) : resolved.cum;
    prevDay = day;
    prevCum = resolved.cum;
    prevKind = resolved.kind;
    deltas.push({ t: pt.t, value: delta });
  }
  return deltas;
}

function formatSignedShares(shares: number): string {
  if (!Number.isFinite(shares)) return "0주";
  const rounded = Math.round(shares);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  return `${sign}${Math.abs(rounded).toLocaleString("ko-KR")}주`;
}

function normalizeSeriesStrip(values: readonly (number | null)[]): readonly (number | null)[] {
  const tail = values.slice(-STRIP_BUCKETS);
  let maxAbs = 0;
  for (const value of tail) {
    if (value !== null && Number.isFinite(value)) {
      const abs = Math.abs(value);
      if (abs > maxAbs) maxAbs = abs;
    }
  }
  return Array.from({ length: STRIP_BUCKETS }, (_, index): number | null => {
    const offset = index - (STRIP_BUCKETS - tail.length);
    if (offset < 0) return null;
    const raw = tail[offset];
    if (raw === undefined || raw === null || !Number.isFinite(raw)) return null;
    if (maxAbs <= 0) return 0;
    return clampUnit(raw / maxAbs);
  });
}

function buildTimeWindowedSeries(deltas: readonly TimedValue[], period: Period): FlowWindowResult | null {
  if (deltas.length === 0) return null;
  if (!isIntraday(period)) {
    const tail = deltas.slice(-STRIP_BUCKETS).map((pt) => pt.value);
    return { values: tail, strip: normalizeSeriesStrip(tail), spanCount: tail.length };
  }
  const stepSec = periodStepSeconds(period);
  const latest = deltas.at(-1)!;
  const latestDay = kstDateOf(latest.t);
  let firstDayT = latest.t;
  const buckets = new Array<number>(STRIP_BUCKETS).fill(0);
  const windowValues: number[] = [];

  for (const pt of deltas) {
    if (kstDateOf(pt.t) !== latestDay) continue;
    if (pt.t < firstDayT) firstDayT = pt.t;
    const age = Math.floor((latest.t - pt.t) / stepSec);
    if (age < 0 || age >= STRIP_BUCKETS) continue;
    const slot = STRIP_BUCKETS - 1 - age;
    buckets[slot] = (buckets[slot] ?? 0) + pt.value;
    windowValues.push(pt.value);
  }

  const firstDayAge = Math.max(0, Math.floor((latest.t - firstDayT) / stepSec));
  const firstActiveSlot = Math.max(0, STRIP_BUCKETS - 1 - firstDayAge);
  const rawStrip: (number | null)[] = buckets.map((val, idx) => (idx < firstActiveSlot ? null : val));
  const spanCount = STRIP_BUCKETS - firstActiveSlot;

  return {
    values: windowValues,
    strip: normalizeSeriesStrip(rawStrip),
    spanCount,
  };
}

interface AxisMeta {
  readonly key: ConsensusAxisKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly colorVar: string;
  readonly cost: SpoofingCost;
}

function summarizeFlowWindow(
  meta: AxisMeta,
  window: FlowWindowResult,
  options: {
    readonly displayValue: (total: number) => number;
    readonly formatValue: (total: number) => string;
    readonly flatAction: string;
    readonly evidencePrefix: (spanCount: number) => string;
    readonly evidenceSuffix?: string;
  },
): FlowAxisAvailable {
  const total = window.values.reduce((sum, item) => sum + item, 0);
  const absSum = window.values.reduce((sum, item) => sum + Math.abs(item), 0);
  const display = options.displayValue(total);
  const dir: PhoneDirection = display > 0 ? "up" : display < 0 ? "down" : "flat";
  const normalized = dir === "flat" ? 0 : absSum > 0 ? clampUnit(total / absSum) : 0;
  const action = dir === "up" ? "순매수" : dir === "down" ? "순매도" : options.flatAction;
  const valueText = options.formatValue(total);
  const suffix = options.evidenceSuffix ?? "";
  return {
    ...meta,
    kind: "available",
    direction: dir,
    strength: Math.abs(normalized),
    normalizedValue: normalized,
    valueText,
    evidence: `${options.evidencePrefix(window.spanCount)} ${action} ${valueText}${suffix}`,
    strip: window.strip,
  };
}

function buildWhaleAxis(page: TickCvdPage | null | undefined): FlowAxisState {
  const meta: AxisMeta = {
    key: CONSENSUS_AXIS_META.whale.key,
    label: "고래 체결",
    shortLabel: CONSENSUS_AXIS_META.whale.shortLabel,
    colorVar: CONSENSUS_AXIS_META.whale.colorVar,
    cost: CONSENSUS_AXIS_META.whale.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "체결 자료 없음", strip: EMPTY_STRIP };
  }
  const sorted = dedupeSortedByTime(page.points);
  const deltas = diffIntradayCumulative(
    sorted.map((point) => ({ t: point.t, value: point.whaleNetMillionWon })),
    isIntraday(page.period),
  );
  const window = buildTimeWindowedSeries(deltas, page.period);
  if (window === null) {
    return { ...meta, kind: "missing", reason: "체결 자료 없음", strip: EMPTY_STRIP };
  }
  return summarizeFlowWindow(meta, window, {
    displayValue: roundedDisplayEok,
    formatValue: formatSignedEokFromMillion,
    flatAction: "균형",
    evidencePrefix: (span) => `최근 ${span}분`,
  });
}

function buildProgramAxis(page: ProgramSeriesPage | null | undefined): FlowAxisState {
  const meta: AxisMeta = {
    key: CONSENSUS_AXIS_META.program.key,
    label: CONSENSUS_AXIS_META.program.label,
    shortLabel: CONSENSUS_AXIS_META.program.shortLabel,
    colorVar: CONSENSUS_AXIS_META.program.colorVar,
    cost: CONSENSUS_AXIS_META.program.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "프로그램 자료 없음", strip: EMPTY_STRIP };
  }
  const sorted = dedupeSortedByTime(page.points);
  const deltas = diffIntradayCumulative(
    sorted.map((point) => ({ t: point.t, value: point.netBuyAmountMillionWon })),
    isIntraday(page.period),
  );
  const window = buildTimeWindowedSeries(deltas, page.period);
  if (window === null) {
    return { ...meta, kind: "missing", reason: "프로그램 자료 없음", strip: EMPTY_STRIP };
  }
  const latestShare = sorted.at(-1)?.programSharePct ?? null;
  const sharePart = latestShare !== null && Number.isFinite(latestShare) ? ` · 비중 ${latestShare.toFixed(1)}%` : "";
  return summarizeFlowWindow(meta, window, {
    displayValue: roundedDisplayEok,
    formatValue: formatSignedEokFromMillion,
    flatAction: "균형",
    evidencePrefix: (span) => `최근 ${span}분`,
    evidenceSuffix: sharePart,
  });
}

function buildBrokerAxis(page: ForeignBrokerSeriesPage | null | undefined): FlowAxisState {
  const meta: AxisMeta = {
    key: CONSENSUS_AXIS_META.broker.key,
    label: CONSENSUS_AXIS_META.broker.label,
    shortLabel: CONSENSUS_AXIS_META.broker.shortLabel,
    colorVar: CONSENSUS_AXIS_META.broker.colorVar,
    cost: CONSENSUS_AXIS_META.broker.cost,
  };
  if (!page || page.state !== "ready" || page.points.length === 0) {
    return { ...meta, kind: "missing", reason: "창구 자료 없음", strip: EMPTY_STRIP };
  }
  const sorted = dedupeSortedByTime(page.points);
  const deltas = diffForeignBrokerCumulative(sorted);
  const window = buildTimeWindowedSeries(deltas, page.period);
  if (window === null) {
    return { ...meta, kind: "missing", reason: "창구 자료 없음", strip: EMPTY_STRIP };
  }
  return summarizeFlowWindow(meta, window, {
    displayValue: (total) => (Number.isFinite(total) ? Math.round(total) : 0),
    formatValue: formatSignedShares,
    flatAction: "보합",
    evidencePrefix: (span) => `상위 창구 ${span}분`,
  });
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
  const sorted = dedupeSortedByTime(page.points).filter((point) => Number.isFinite(point.buyRatioPct));
  if (sorted.length === 0) {
    return { ...meta, kind: "missing", reason: "체결 압력 자료 없음", strip: EMPTY_STRIP };
  }
  const intraday = isIntraday(page.period);
  let recent = sorted.slice(-STRIP_BUCKETS);
  let stripInput: readonly (number | null)[];
  if (intraday) {
    const stepSec = periodStepSeconds(page.period);
    const latest = sorted.at(-1)!;
    const latestDay = kstDateOf(latest.t);
    let firstDayT = latest.t;
    const buckets = new Array<number>(STRIP_BUCKETS).fill(0);
    const inWindow: typeof sorted = [];
    for (const pt of sorted) {
      if (kstDateOf(pt.t) !== latestDay) continue;
      if (pt.t < firstDayT) firstDayT = pt.t;
      const age = Math.floor((latest.t - pt.t) / stepSec);
      if (age < 0 || age >= STRIP_BUCKETS) continue;
      const slot = STRIP_BUCKETS - 1 - age;
      buckets[slot] = (pt.buyRatioPct - 50) / 50;
      inWindow.push(pt);
    }
    recent = inWindow;
    const firstDayAge = Math.max(0, Math.floor((latest.t - firstDayT) / stepSec));
    const firstActiveSlot = Math.max(0, STRIP_BUCKETS - 1 - firstDayAge);
    stripInput = buckets.map((val, idx) => (idx < firstActiveSlot ? null : val));
  } else {
    stripInput = recent.map((point) => (point.buyRatioPct - 50) / 50);
  }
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
    strip: normalizeSeriesStrip(stripInput),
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
