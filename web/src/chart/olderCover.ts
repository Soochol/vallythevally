import type { ITimeScaleApi, Time } from "lightweight-charts";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { toChartTime } from "../lib/time";

export const LOAD_OLDER_MIN = 50;
export const MAX_HELD_BARS = 20_000;
export const OLDER_PAGE_MIN = 500;
export const OLDER_PAGE_MAX = 1000;
export const MAX_FILL_PAGES = 10;
export const FILL_PARTIAL_MS = 400;

export interface OlderCoverInput {
  scale: Pick<ITimeScaleApi<Time>, "getVisibleLogicalRange" | "timeToIndex">;
  bars: readonly { readonly t: UnixSeconds }[];
  hasOlder: boolean;
}

export function olderCover({ scale, bars, hasOlder }: OlderCoverInput): number {
  const range = scale.getVisibleLogicalRange();
  const first = bars[0];
  if (!range || !first || !hasOlder) return 0;
  const emptyLeft = (scale.timeToIndex(toChartTime(first.t), false) ?? 0) - range.from;
  const ahead = bars.length >= MAX_HELD_BARS ? 0 : Math.max(LOAD_OLDER_MIN, Math.ceil(range.to - range.from));
  return Math.max(0, Math.ceil(ahead + emptyLeft));
}

export function olderPageLimit(remaining: number): number {
  return Math.min(OLDER_PAGE_MAX, Math.max(OLDER_PAGE_MIN, Math.ceil(remaining)));
}
