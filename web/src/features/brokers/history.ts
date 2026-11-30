import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { cumulativeUntil, type BoardAxis, type BrokerTrack } from "./board";

const KST_OFFSET_MS = 9 * 3600 * 1000;
const KST_OFFSET_SECONDS = 9 * 3600;
const OPEN_SECONDS = 9 * 3600;
const DAY_SECONDS = 24 * 3600;

export interface AxisGapRange {
  readonly left: number;
  readonly width: number;
}

export function priceAt(bars: readonly Bar[], t: UnixSeconds): number | null {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found < 0 ? null : bars[found]!.c;
}

export function estimatedAvgPrice(
  track: BrokerTrack,
  bars: readonly Bar[],
  cursor: UnixSeconds | null,
): number | null {
  if (bars.length === 0 || track.events.length === 0) return null;
  const cumulative = cumulativeUntil(track, cursor);
  if (cumulative === null || cumulative === 0) return null;
  const side = cumulative > 0 ? 1 : -1;
  let qtySum = 0;
  let weightedSum = 0;
  for (const event of track.events) {
    if (cursor !== null && event.t > cursor) break;
    if (Math.sign(event.net) !== side) continue;
    const price = priceAt(bars, event.t);
    if (price === null) continue;
    const qty = Math.abs(event.net);
    qtySum += qty;
    weightedSum += qty * price;
  }
  return qtySum === 0 ? null : Math.round(weightedSum / qtySum);
}

export function kstDateOf(unixMs: number): string {
  const date = new Date(unixMs + KST_OFFSET_MS);
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

export function formatMonthDay(date: string): string {
  return `${date.slice(4, 6)}-${date.slice(6, 8)}`;
}

export function formatIsoDate(date: string): string {
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
}

export function kstDayBounds(date: string): { readonly start: UnixSeconds; readonly open: UnixSeconds; readonly end: UnixSeconds } {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6));
  const day = Number(date.slice(6, 8));
  const dayStart = Math.floor(Date.UTC(year, month - 1, day) / 1000) - KST_OFFSET_SECONDS;
  return { start: dayStart, open: dayStart + OPEN_SECONDS, end: dayStart + DAY_SECONDS };
}

export function dayBars(bars: readonly Bar[], date: string): readonly Bar[] {
  const { start, end } = kstDayBounds(date);
  return bars.filter((bar) => bar.t >= start && bar.t < end);
}

export function axisGapRanges(gaps: readonly (readonly [UnixSeconds, UnixSeconds])[], axis: BoardAxis): readonly AxisGapRange[] {
  const span = axis.to - axis.from;
  if (span <= 0 || gaps.length === 0) return [];
  const ranges: AxisGapRange[] = [];
  for (const [rawFrom, rawTo] of gaps) {
    const from = Math.max(rawFrom, axis.from);
    const to = Math.min(rawTo, axis.to);
    if (to <= from) continue;
    ranges.push({
      left: ((from - axis.from) / span) * 100,
      width: ((to - from) / span) * 100,
    });
  }
  return ranges;
}

export function gapContaining(
  gaps: readonly (readonly [UnixSeconds, UnixSeconds])[],
  t: UnixSeconds | null,
): readonly [UnixSeconds, UnixSeconds] | null {
  if (t === null) return null;
  for (const gap of gaps) {
    if (t >= gap[0] && t <= gap[1]) return gap;
  }
  return null;
}
