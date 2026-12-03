import type { Bar } from "../api/generated/Bar";
import type { KstDate } from "../api/generated/KstDate";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { History } from "./barFeed";
import { kstDateOf, lastBarBefore } from "./barJump";
import { dayInterval } from "./jumpDate";

export interface DayCutoff {
  readonly date: KstDate;
  readonly end: UnixSeconds;
}

export type CutoffStep =
  | { readonly kind: "moved"; readonly cutoff: DayCutoff }
  | { readonly kind: "live" }
  | { readonly kind: "needOlder" };

const cutCache = new WeakMap<History, Map<UnixSeconds, History>>();

function countBefore(bars: readonly Bar[], end: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t < end) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function firstIndexAfter(bars: readonly Bar[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo < bars.length ? lo : -1;
}

export function cutHistory(h: History, cutoff: DayCutoff | null): History {
  if (cutoff === null) return h;
  let byEnd = cutCache.get(h);
  const cached = byEnd?.get(cutoff.end);
  if (cached) return cached;
  const kept = countBefore(h.bars, cutoff.end);
  const current = h.current !== null && h.current.t < cutoff.end ? h.current : null;
  const next: History = kept === h.bars.length && current === h.current
    ? h
    : { bars: h.bars.slice(0, kept), current, nextBefore: h.nextBefore };
  if (!byEnd) {
    byEnd = new Map();
    cutCache.set(h, byEnd);
  }
  byEnd.set(cutoff.end, next);
  return next;
}

export function cutoffAt(bars: readonly Bar[], date: KstDate): DayCutoff | null {
  const end = lastBarBefore(bars, dayInterval(date));
  if (!end) return null;
  const barDate = kstDateOf(bars[end.index]!.t);
  return { date: barDate, end: dayInterval(barDate).end };
}

export function stepCutoff(raw: readonly Bar[], cut: readonly Bar[], dir: -1 | 1, today: KstDate): CutoffStep {
  if (dir > 0) {
    const lastCut = cut.at(-1);
    if (!lastCut) return { kind: "live" };
    const nextIndex = firstIndexAfter(raw, lastCut.t);
    if (nextIndex === -1) return { kind: "live" };
    const nextDate = kstDateOf(raw[nextIndex]!.t);
    if (nextDate >= today) return { kind: "live" };
    return { kind: "moved", cutoff: { date: nextDate, end: dayInterval(nextDate).end } };
  }
  if (cut.length <= 1) return { kind: "needOlder" };
  const prevDate = kstDateOf(cut[cut.length - 2]!.t);
  return { kind: "moved", cutoff: { date: prevDate, end: dayInterval(prevDate).end } };
}
