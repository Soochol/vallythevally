import type { OpsTraffic } from "../../api/generated/contract/OpsTraffic";
import type { OpsTrafficRange } from "../../api/generated/contract/OpsTrafficRange";
import { formatKstClock, formatKstDayWithWeekday, formatKstMinute } from "../../lib/time";

export type TrafficValues = readonly (number | null)[];

export interface SlotValue {
  readonly slot: number;
  readonly value: number;
}

export interface SlotRun {
  readonly start: number;
  readonly end: number;
}

export interface YScale {
  readonly top: number;
  readonly ticks: readonly number[];
}

export interface XTick {
  readonly slot: number;
  readonly label: string;
}

const HOUR_SECS = 3600;
const DAY_SECS = 24 * HOUR_SECS;
const X_TICK_SPACE = 56;
const X_TICK_STEPS: Record<OpsTrafficRange, readonly number[]> = {
  today: [HOUR_SECS, 2 * HOUR_SECS, 3 * HOUR_SECS, 6 * HOUR_SECS, 12 * HOUR_SECS],
  week: [DAY_SECS, 2 * DAY_SECS, 3 * DAY_SECS],
  month: [DAY_SECS, 2 * DAY_SECS, 5 * DAY_SECS, 7 * DAY_SECS, 14 * DAY_SECS],
};

export function yScale(series: readonly TrafficValues[]): YScale {
  const max = series.reduce((found, values) => values.reduce<number>((high, value) => Math.max(high, value ?? 0), found), 0);
  const rough = Math.max(1, max / 3);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((unit) => unit * magnitude).find((candidate) => candidate >= rough) ?? 10 * magnitude;
  const count = Math.max(1, Math.ceil(max / step));
  return { top: count * step, ticks: Array.from({ length: count + 1 }, (_, index) => index * step) };
}

export function lineSegments(values: TrafficValues): SlotValue[][] {
  const segments: SlotValue[][] = [];
  let open: SlotValue[] | null = null;
  values.forEach((value, slot) => {
    if (value === null) {
      open = null;
      return;
    }
    if (open === null) {
      open = [];
      segments.push(open);
    }
    open.push({ slot, value });
  });
  return segments;
}

export function lastKnownSlot(series: readonly TrafficValues[]): number | null {
  const last = Math.max(-1, ...series.map((values) => values.findLastIndex((value) => value !== null)));
  return last < 0 ? null : last;
}

export function partialRuns(traffic: OpsTraffic): SlotRun[] {
  const runs: SlotRun[] = [];
  traffic.unknownMinutes.forEach((unknown, slot) => {
    if (unknown === 0 || traffic.connections[slot] === null) return;
    const last = runs.at(-1);
    if (last?.end === slot) runs[runs.length - 1] = { ...last, end: slot + 1 };
    else runs.push({ start: slot, end: slot + 1 });
  });
  return runs;
}

export function partialText(traffic: OpsTraffic, slot: number): string | null {
  const unknown = traffic.unknownMinutes[slot] ?? 0;
  return unknown === 0 || traffic.connections[slot] === null ? null : `${traffic.stepSecs / 60}분 중 ${unknown}분 기록 없음`;
}

const COMPACT_FROM = 10_000;
const COMPACT = new Intl.NumberFormat("ko-KR", { notation: "compact" });

export function tickText(value: number): string {
  return value < COMPACT_FROM ? value.toLocaleString("ko-KR") : COMPACT.format(value);
}

export function clampSlot(slot: number, count: number): number {
  return Math.min(count - 1, Math.max(0, slot));
}

export function slotAt(offset: number, width: number, count: number): number {
  return clampSlot(Math.floor((offset / width) * count), count);
}

export function slotCenter(slot: number, width: number, count: number): number {
  return ((slot + 0.5) / count) * width;
}

export function slotTimeText(range: OpsTrafficRange, from: number, stepSecs: number, slot: number): string {
  const at = from + slot * stepSecs;
  return range === "today" ? formatKstClock(at) : `${formatKstDayWithWeekday(at)} ${formatKstClock(at)}`;
}

function tickLabel(range: OpsTrafficRange, at: number): string {
  return range === "today" ? formatKstClock(at) : formatKstMinute(at).slice(5, 10).replace("-", ".");
}

export function xTicks(range: OpsTrafficRange, from: number, stepSecs: number, count: number, width: number): XTick[] {
  const span = count * stepSecs;
  const room = Math.max(1, Math.floor(width / X_TICK_SPACE));
  const steps = X_TICK_STEPS[range];
  const every = steps.find((candidate) => Math.ceil(span / candidate) <= room) ?? steps.at(-1)!;
  return Array.from({ length: Math.ceil(span / every) }, (_, index) => {
    const offset = index * every;
    return { slot: offset / stepSecs, label: tickLabel(range, from + offset) };
  });
}
