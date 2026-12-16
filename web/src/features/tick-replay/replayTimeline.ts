import type { BookReplayMeta } from "../../api/generated/BookReplayMeta";
import { type ReplayGap, uncoveredGapAt } from "../book-replay/replay";
import { PREMARKET_START_MIN, REGULAR_END_MIN, REGULAR_START_MIN } from "../../replay/replayModel";

export interface SecondRange {
  readonly startSec: number;
  readonly endSec: number;
}

export interface TimelineMinute {
  readonly minute: number;
  readonly volume: number;
}

interface ReplayMetaShape {
  readonly covered: BookReplayMeta["covered"];
  readonly gapsMs: BookReplayMeta["gapsMs"];
  readonly minutes: readonly { readonly minute: number; readonly volume: number }[];
}

export function timelineRange(meta: ReplayMetaShape | undefined): SecondRange {
  let firstMinute = REGULAR_START_MIN;
  let lastMinute = REGULAR_END_MIN - 1;
  if (meta !== undefined) {
    for (const [lo, hi] of meta.covered) {
      firstMinute = Math.min(firstMinute, lo);
      lastMinute = Math.max(lastMinute, hi);
    }
    for (const point of meta.minutes) {
      firstMinute = Math.min(firstMinute, point.minute);
      lastMinute = Math.max(lastMinute, point.minute);
    }
  }
  return { startSec: Math.max(PREMARKET_START_MIN, firstMinute) * 60, endSec: (lastMinute + 1) * 60 };
}

export function gapRanges(meta: ReplayMetaShape | undefined): readonly SecondRange[] {
  if (meta === undefined) return [];
  const raw: SecondRange[] = meta.gapsMs.map(([from, to]) => ({ startSec: from / 1_000, endSec: to / 1_000 }));
  for (let index = 1; index < meta.covered.length; index++) {
    const previousEnd = meta.covered[index - 1]![1];
    const nextStart = meta.covered[index]![0];
    if (nextStart > previousEnd + 1) raw.push({ startSec: (previousEnd + 1) * 60, endSec: nextStart * 60 });
  }
  raw.sort((a, b) => a.startSec - b.startSec);
  const merged: SecondRange[] = [];
  for (const range of raw) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.startSec <= last.endSec) {
      merged[merged.length - 1] = { startSec: last.startSec, endSec: Math.max(last.endSec, range.endSec) };
    } else if (range.endSec > range.startSec) {
      merged.push(range);
    }
  }
  return merged;
}

function gapRangeAt(ranges: readonly SecondRange[], sec: number): SecondRange | null {
  return ranges.find((range) => sec >= range.startSec && sec < range.endSec) ?? null;
}

export function gapAt(meta: ReplayMetaShape | undefined, sec: number): ReplayGap | null {
  const range = gapRangeAt(gapRanges(meta), sec);
  return range === null ? null : { startMinute: Math.floor(range.startSec / 60), endMinute: Math.ceil(range.endSec / 60) - 1 };
}

export function replayGapAt(meta: ReplayMetaShape | undefined, sec: number, tick: boolean): ReplayGap | null {
  if (tick) return gapAt(meta, sec);
  return meta === undefined ? null : uncoveredGapAt(meta.covered, Math.floor(sec / 60));
}

export function volumeMinutes(meta: ReplayMetaShape | undefined, range: SecondRange, throughSec: number | null): readonly TimelineMinute[] {
  if (meta === undefined) return [];
  const firstMinute = Math.floor(range.startSec / 60);
  const lastMinute = Math.ceil(range.endSec / 60) - 1;
  const limit = throughSec === null ? lastMinute : Math.min(lastMinute, Math.floor(throughSec / 60) - 1);
  const minutes: TimelineMinute[] = [];
  for (const point of meta.minutes) {
    if (point.minute >= firstMinute && point.minute <= limit && point.volume > 0) {
      minutes.push({ minute: point.minute, volume: point.volume });
    }
  }
  return minutes;
}

export function clampSec(sec: number, range: SecondRange): number {
  return Math.max(range.startSec, Math.min(range.endSec - 1, sec));
}

export function secAtRatio(ratio: number, range: SecondRange): number {
  return clampSec(Math.floor(range.startSec + Math.max(0, Math.min(1, ratio)) * (range.endSec - range.startSec)), range);
}

export function ratioAtSec(sec: number, range: SecondRange): number {
  const span = Math.max(1, range.endSec - range.startSec);
  return Math.max(0, Math.min(1, (sec - range.startSec) / span));
}
