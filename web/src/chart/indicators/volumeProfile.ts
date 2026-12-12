import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { VolumeProfilePage } from "../../api/generated/VolumeProfilePage";
import { isIntraday, kstDay } from "../../lib/time";
import type { VolumeProfileSpec } from "./kinds";

export type VolumeProfileMode = "vrvp" | "session";

export interface VolumeProfileBinView {
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly buyVol: number;
  readonly sellVol: number;
  readonly totalVol: number;
  readonly inValueArea: boolean;
}

export interface VolumeProfileResult {
  readonly bins: readonly VolumeProfileBinView[];
  readonly pocPrice: number | null;
  readonly vahPrice: number | null;
  readonly valPrice: number | null;
  readonly maxBinVol: number;
  readonly totalVol: number;
}

export interface LogicalIndexRange {
  readonly from: number;
  readonly to: number;
}

export interface VisibleBarSlice {
  readonly startIdx: number;
  readonly endIdx: number;
  readonly bars: readonly Bar[];
}

export interface VolumeProfileSession {
  readonly day: number;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly bars: readonly Bar[];
}

export type VolumeProfilePlacement =
  | { readonly kind: "rightEdge"; readonly result: VolumeProfileResult }
  | {
      readonly kind: "sessionSpan";
      readonly day: number;
      readonly startIdx: number;
      readonly endIdx: number;
      readonly result: VolumeProfileResult;
    };

const EMPTY_RESULT: VolumeProfileResult = {
  bins: [],
  pocPrice: null,
  vahPrice: null,
  valPrice: null,
  maxBinVol: 0,
  totalVol: 0,
};

const VA_RATIO_TOLERANCE = 1e-12;

function barBuyShare(bar: Bar): number {
  const range = bar.h - bar.l;
  if (range > 0) return Math.min(1, Math.max(0, (bar.c - bar.l) / range));
  if (bar.c > bar.o) return 1;
  if (bar.c < bar.o) return 0;
  return 0.5;
}

export function computeBarVolumeProfile(
  bars: readonly Bar[],
  binsCount = 32,
  valueAreaPct = 70,
): VolumeProfileResult {
  if (bars.length === 0 || !Number.isFinite(binsCount) || binsCount <= 0) {
    return EMPTY_RESULT;
  }
  const count = Math.max(1, Math.min(200, Math.round(binsCount)));

  let minP = Infinity;
  let maxP = -Infinity;
  for (const bar of bars) {
    if (bar.l < minP) minP = bar.l;
    if (bar.h > maxP) maxP = bar.h;
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= 0 || minP > maxP) {
    return EMPTY_RESULT;
  }

  if (maxP === minP) {
    let buyVol = 0;
    let sellVol = 0;
    let totalVol = 0;
    for (const bar of bars) {
      const vol = Math.max(0, bar.v);
      if (!(vol > 0)) continue;
      const buy = vol * barBuyShare(bar);
      buyVol += buy;
      sellVol += vol - buy;
      totalVol += vol;
    }
    if (totalVol <= 0) return EMPTY_RESULT;
    return {
      bins: [{ low: minP, high: maxP, mid: minP, buyVol, sellVol, totalVol, inValueArea: true }],
      pocPrice: minP,
      vahPrice: maxP,
      valPrice: minP,
      maxBinVol: totalVol,
      totalVol,
    };
  }

  const span = maxP - minP;
  const step = span / count;
  const raw = Array.from({ length: count }, (_, idx) => ({
    low: minP + idx * step,
    high: idx + 1 === count ? maxP : minP + (idx + 1) * step,
    mid: minP + (idx + 0.5) * step,
    buyVol: 0,
    sellVol: 0,
    totalVol: 0,
  }));

  for (const bar of bars) {
    const vol = Math.max(0, bar.v);
    if (!(vol > 0)) continue;
    const buy = vol * barBuyShare(bar);
    const sell = vol - buy;
    const range = bar.h - bar.l;
    if (range <= 0) {
      const idx = Math.max(0, Math.min(count - 1, Math.floor(((bar.l - minP) / span) * count)));
      const bin = raw[idx]!;
      bin.buyVol += buy;
      bin.sellVol += sell;
      bin.totalVol += vol;
      continue;
    }
    let loIdx = Math.max(0, Math.min(count - 1, Math.floor(((bar.l - minP) / span) * count)));
    let hiIdx = Math.max(0, Math.min(count - 1, Math.floor(((bar.h - minP) / span) * count)));
    if (loIdx > 0 && bar.l < raw[loIdx]!.low) loIdx--;
    if (hiIdx + 1 < count && bar.h > raw[hiIdx]!.high) hiIdx++;
    for (let k = loIdx; k <= hiIdx; k++) {
      const bin = raw[k]!;
      const overlap = Math.min(bar.h, bin.high) - Math.max(bar.l, bin.low);
      if (overlap <= 0) continue;
      const weight = overlap / range;
      bin.buyVol += buy * weight;
      bin.sellVol += sell * weight;
      bin.totalVol += vol * weight;
    }
  }

  let totalVol = 0;
  let maxBinVol = 0;
  let pocIdx = 0;
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i]!.totalVol;
    totalVol += t;
    if (t > maxBinVol) {
      maxBinVol = t;
      pocIdx = i;
    }
  }
  if (totalVol <= 0) {
    return {
      bins: raw.map((bin) => ({ ...bin, inValueArea: false })),
      pocPrice: null,
      vahPrice: null,
      valPrice: null,
      maxBinVol: 0,
      totalVol: 0,
    };
  }

  const clampedPct = Number.isFinite(valueAreaPct) ? Math.min(100, Math.max(10, valueAreaPct)) : 70;
  const target = totalVol * (clampedPct / 100) * (1 - VA_RATIO_TOLERANCE);
  let vaVol = raw[pocIdx]!.totalVol;
  let vaLo = pocIdx;
  let vaHi = pocIdx;
  while (vaVol < target && (vaLo > 0 || vaHi + 1 < raw.length)) {
    const down = vaLo > 0 ? raw[vaLo - 1]!.totalVol : -1;
    const up = vaHi + 1 < raw.length ? raw[vaHi + 1]!.totalVol : -1;
    if (up >= down && vaHi + 1 < raw.length) {
      vaHi++;
      vaVol += raw[vaHi]!.totalVol;
    } else if (vaLo > 0) {
      vaLo--;
      vaVol += raw[vaLo]!.totalVol;
    } else {
      break;
    }
  }

  const bins: VolumeProfileBinView[] = raw.map((bin, idx) => ({
    ...bin,
    inValueArea: idx >= vaLo && idx <= vaHi,
  }));

  return {
    bins,
    pocPrice: bins[pocIdx]!.mid,
    vahPrice: bins[vaHi]!.high,
    valPrice: bins[vaLo]!.low,
    maxBinVol,
    totalVol,
  };
}

export function fromServerVolumeProfile(page: VolumeProfilePage): VolumeProfileResult {
  if (page.bins.length === 0) {
    return EMPTY_RESULT;
  }
  const step = page.bins.length > 1 ? Math.max(1, page.bins[1]!.price - page.bins[0]!.price) : 1;
  const pocPrice = page.pocPrice ?? null;
  const vahPrice = page.vahPrice ?? null;
  const valPrice = page.valPrice ?? null;
  let maxBinVol = 0;
  let totalVol = 0;
  const bins: VolumeProfileBinView[] = page.bins.map((b) => {
    totalVol += b.totalVol;
    if (b.totalVol > maxBinVol) maxBinVol = b.totalVol;
    return {
      low: b.price,
      high: b.price + step,
      mid: b.price + step / 2,
      buyVol: b.buyVol,
      sellVol: b.sellVol,
      totalVol: b.totalVol,
      inValueArea: vahPrice !== null && valPrice !== null && b.price >= valPrice && b.price <= vahPrice,
    };
  });
  return {
    bins,
    pocPrice,
    vahPrice,
    valPrice,
    maxBinVol,
    totalVol,
  };
}

export function sliceVisibleBars(
  bars: readonly Bar[],
  visibleRange: LogicalIndexRange | null,
): VisibleBarSlice {
  if (bars.length === 0) {
    return { startIdx: 0, endIdx: -1, bars: [] };
  }
  if (visibleRange === null) {
    return { startIdx: 0, endIdx: bars.length - 1, bars };
  }
  const startIdx = Math.max(0, Math.floor(visibleRange.from));
  const endIdx = Math.min(bars.length - 1, Math.ceil(visibleRange.to));
  if (startIdx > endIdx) {
    return { startIdx, endIdx, bars: [] };
  }
  return { startIdx, endIdx, bars: bars.slice(startIdx, endIdx + 1) };
}

export function groupBarsByKstSession(bars: readonly Bar[]): VolumeProfileSession[] {
  if (bars.length === 0) return [];
  const sessions: VolumeProfileSession[] = [];
  let startIdx = 0;
  let currentDay = kstDay(bars[0]!.t);
  for (let i = 1; i < bars.length; i++) {
    const day = kstDay(bars[i]!.t);
    if (day !== currentDay) {
      sessions.push({ day: currentDay, startIdx, endIdx: i - 1, bars: bars.slice(startIdx, i) });
      startIdx = i;
      currentDay = day;
    }
  }
  sessions.push({ day: currentDay, startIdx, endIdx: bars.length - 1, bars: bars.slice(startIdx) });
  return sessions;
}

export function buildVolumeProfilePlacements(
  bars: readonly Bar[],
  spec: Pick<VolumeProfileSpec, "mode" | "bins" | "valueAreaPct">,
  period: Period,
  visibleRange: LogicalIndexRange | null,
): VolumeProfilePlacement[] {
  if (bars.length === 0) return [];
  if (spec.mode === "vrvp" || !isIntraday(period)) {
    const slice = sliceVisibleBars(bars, visibleRange);
    const result = computeBarVolumeProfile(slice.bars, spec.bins, spec.valueAreaPct);
    return result.totalVol > 0 ? [{ kind: "rightEdge", result }] : [];
  }
  const sessions = groupBarsByKstSession(bars);
  let visibleSessions = sessions;
  if (visibleRange !== null) {
    const visFrom = Math.max(0, Math.floor(visibleRange.from));
    const visTo = Math.min(bars.length - 1, Math.ceil(visibleRange.to));
    if (visFrom > visTo) return [];
    visibleSessions = sessions.filter((session) => session.endIdx >= visFrom && session.startIdx <= visTo);
  }
  const placements: VolumeProfilePlacement[] = [];
  for (const session of visibleSessions) {
    const result = computeBarVolumeProfile(session.bars, spec.bins, spec.valueAreaPct);
    if (result.totalVol > 0) {
      placements.push({
        kind: "sessionSpan",
        day: session.day,
        startIdx: session.startIdx,
        endIdx: session.endIdx,
        result,
      });
    }
  }
  return placements;
}

export function activeVolumeProfileSummary(
  bars: readonly Bar[],
  spec: Pick<VolumeProfileSpec, "mode" | "bins" | "valueAreaPct">,
  period: Period,
  visibleRange: LogicalIndexRange | null,
  hoverTime: UnixSeconds | null,
): VolumeProfileResult | null {
  if (bars.length === 0) return null;
  if (spec.mode === "vrvp" || !isIntraday(period)) {
    const slice = sliceVisibleBars(bars, visibleRange);
    const result = computeBarVolumeProfile(slice.bars, spec.bins, spec.valueAreaPct);
    return result.totalVol > 0 ? result : null;
  }
  const sessions = groupBarsByKstSession(bars);
  if (sessions.length === 0) return null;

  let candidates = sessions;
  if (visibleRange !== null) {
    const visFrom = Math.max(0, Math.floor(visibleRange.from));
    const visTo = Math.min(bars.length - 1, Math.ceil(visibleRange.to));
    if (visFrom > visTo) return null;
    candidates = sessions.filter((session) => session.endIdx >= visFrom && session.startIdx <= visTo);
    if (candidates.length === 0) return null;
  }

  let chosen: VolumeProfileSession | undefined;
  if (hoverTime !== null) {
    const targetDay = kstDay(hoverTime);
    chosen = candidates.find((session) => session.day === targetDay);
  }
  chosen ??= candidates[candidates.length - 1]!;
  const result = computeBarVolumeProfile(chosen.bars, spec.bins, spec.valueAreaPct);
  return result.totalVol > 0 ? result : null;
}
