import type { PatternBar } from "../../api/generated/PatternBar";
import type { SavedMiniBar } from "../../api/generated/SavedMiniBar";
import { clampCoreIndex } from "../../stores/similarExplain";

export interface PatternCandle {
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
  readonly ma5: number | null;
  readonly ma20: number | null;
}

function finiteOrNull(v: number | null): number | null {
  return v !== null && Number.isFinite(v) ? v : null;
}

export function normalizeBars(bars: readonly PatternBar[], coreStartIndex: number): PatternCandle[] {
  const valid = bars.filter((b) => Number.isFinite(b.open) && Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close));
  if (valid.length === 0) return [];
  const start = clampCoreIndex(coreStartIndex, valid.length);
  const anchor = valid[start]!.open;
  const atrSum = valid.reduce((acc, b) => {
    const a = b.atr20 !== null && Number.isFinite(b.atr20) && b.atr20 > 0 ? b.atr20 : Math.max(Math.abs(b.high - b.low), 1);
    return acc + (Number.isFinite(a) ? a : 1);
  }, 0);
  const atr = atrSum / valid.length || 1;
  return valid.map((b) => ({
    o: (b.open - anchor) / atr,
    h: (b.high - anchor) / atr,
    l: (b.low - anchor) / atr,
    c: (b.close - anchor) / atr,
    ma5: finiteOrNull(b.ma5) !== null ? (b.ma5! - anchor) / atr : null,
    ma20: finiteOrNull(b.ma20) !== null ? (b.ma20! - anchor) / atr : null,
  }));
}

export function fromMiniBars(bars: readonly SavedMiniBar[]): PatternCandle[] {
  return bars
    .filter((b) => Number.isFinite(b.o) && Number.isFinite(b.h) && Number.isFinite(b.l) && Number.isFinite(b.c))
    .map((b) => ({ o: b.o, h: b.h, l: b.l, c: b.c, ma5: null, ma20: null }));
}

export interface SplitCandles {
  readonly before: readonly PatternCandle[];
  readonly core: readonly PatternCandle[];
}

export function splitCandles(
  bars: readonly PatternBar[],
  miniBars: readonly SavedMiniBar[] | null | undefined,
  coreStartIndex: number,
): SplitCandles {
  const points = bars.length > 0 ? normalizeBars(bars, coreStartIndex) : fromMiniBars(miniBars ?? []);
  const start = clampCoreIndex(coreStartIndex, points.length);
  return { before: points.slice(0, start), core: points.slice(start) };
}
