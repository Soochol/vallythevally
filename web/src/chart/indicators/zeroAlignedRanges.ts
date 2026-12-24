import type { PriceRange } from "lightweight-charts";

export interface SignedExtent {
  readonly min: number;
  readonly max: number;
}

export interface ZeroAlignedRanges {
  readonly line: PriceRange;
  readonly bars: PriceRange;
}

const LINE_SIDE_FLOOR = 0.25;

export function signedExtent(points: readonly { readonly t: number; readonly v: number }[], from: number, to: number): SignedExtent {
  let min = 0;
  let max = 0;
  for (const { t, v } of points) {
    if (t < from) continue;
    if (t > to) break;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

export function zeroAlignedRanges(line: SignedExtent, bars: SignedExtent): ZeroAlignedRanges | null {
  const lineSpan = line.max - line.min;
  const barSpan = bars.max - bars.min;
  if (lineSpan === 0 || barSpan === 0) return null;
  const roomFor = (bar: number, ofLine: number) => Math.max(bar / barSpan, Math.min(LINE_SIDE_FLOOR, ofLine / lineSpan));
  const up = roomFor(bars.max, line.max);
  const down = roomFor(-bars.min, -line.min);
  const upShare = up / (up + down);
  const downShare = down / (up + down);
  const rangeOf = ({ min, max }: SignedExtent): PriceRange => {
    const span = Math.max(upShare > 0 ? max / upShare : 0, downShare > 0 ? -min / downShare : 0);
    return { minValue: 0 - span * downShare, maxValue: span * upShare };
  };
  return { line: rangeOf(line), bars: rangeOf(bars) };
}
