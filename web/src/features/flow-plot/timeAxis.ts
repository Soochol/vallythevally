import { computeTimeTicks, REGULAR_END, REGULAR_START, type NumericRange, type TimeTick } from "../index-intraday/axis";
import type { FlowFrame } from "./types";

export const FLOW_DAY_START = REGULAR_START;
export const FLOW_DAY_END = REGULAR_END;
export const FLOW_MAX_POINTS = 720;

export function flowTimeDomain(frame: FlowFrame, count: number): NumericRange {
  let min = FLOW_DAY_START;
  let max = FLOW_DAY_END;
  if (count > 0) {
    min = Math.min(min, frame.minutes[0]!);
    max = Math.max(max, frame.minutes[count - 1]!);
  }
  return { min, max };
}

export function minuteToX(minute: number, domain: NumericRange, left: number, width: number): number {
  return left + ((minute - domain.min) / Math.max(1, domain.max - domain.min)) * width;
}

export function xToMinute(x: number, domain: NumericRange, left: number, width: number): number {
  return domain.min + ((x - left) / Math.max(1, width)) * (domain.max - domain.min);
}

export function visibleCount(frame: FlowFrame, throughMinute: number | null): number {
  const total = frame.minutes.length;
  if (throughMinute === null) return total;
  let low = 0;
  let high = total;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (frame.minutes[middle]! <= throughMinute) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function nearestIndex(frame: FlowFrame, count: number, minute: number): number {
  if (count <= 0) return -1;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (frame.minutes[middle]! < minute) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && minute - frame.minutes[low - 1]! <= frame.minutes[low]! - minute) return low - 1;
  return low;
}

export function formatMinute(minute: number): string {
  const hour = Math.floor(minute / 60);
  const rest = Math.round(minute - hour * 60);
  return `${String(hour).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function flowTimeTicks(domain: NumericRange, plotLeft: number, plotWidth: number, canvasWidth: number): TimeTick[] {
  return computeTimeTicks(domain, plotLeft, plotWidth, canvasWidth);
}
