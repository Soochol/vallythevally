import type { ReplayFill } from "../../../journal/replayFills";
import type { FormingBar } from "../../../replay/replayEngine";
import type { ReplayMinutePoint } from "../../../replay/replayModel";
import { parseDayUtcMs, tfStepMinutes } from "../journalEngine";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "../journalTypes";

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;
const REGULAR_OPEN_SECOND = 9 * 3600;
const PREMARKET_OPEN_SECOND = 8 * 3600;

export const FILL_LEAD_SECONDS = 3;

export const dayStartOf = (day: string): number => Math.floor(parseDayUtcMs(day) / 1000) - KST_OFFSET_SECONDS;

export const secondOfFill = (fill: JournalFill): number => fill.seconds ?? fill.minutes * 60;

export const momentOf = (fill: JournalFill): number => dayStartOf(fill.day) + secondOfFill(fill);

export const dayOfMoment = (at: number): string => new Date((at + KST_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);

export const secondOfMoment = (at: number): number => (((at + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;

export const compactDay = (day: string): string => day.replaceAll("-", "");

export function fillsInOrder(trades: readonly JournalTrade[]): readonly JournalFill[] {
  return trades
    .flatMap((trade) => [...trade.buys, ...trade.sells])
    .sort((a, b) => momentOf(a) - momentOf(b) || (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1));
}

export function openSecondOf(fills: readonly JournalFill[], day: string): number {
  return fills.some((fill) => fill.day === day && secondOfFill(fill) < REGULAR_OPEN_SECOND) ? PREMARKET_OPEN_SECOND : REGULAR_OPEN_SECOND;
}

export function neighbourFill(fills: readonly JournalFill[], at: number, step: -1 | 1): JournalFill | null {
  if (step === 1) return fills.find((fill) => momentOf(fill) > at + FILL_LEAD_SECONDS) ?? null;
  return fills.findLast((fill) => momentOf(fill) < at) ?? null;
}

export const ladderFillsOfDay = (fills: readonly JournalFill[], day: string): readonly ReplayFill[] =>
  fills
    .filter((fill) => fill.day === day)
    .map((fill) => ({ side: fill.side, price: fill.price, quantity: fill.qty, secondOfDay: secondOfFill(fill) }));

export interface HoldingAt {
  readonly quantity: number;
  readonly average: number;
}

export function holdingAt(fills: readonly JournalFill[], at: number): HoldingAt | null {
  let quantity = 0;
  let average = 0;
  for (const fill of fills) {
    if (momentOf(fill) > at) break;
    if (fill.side === "buy") {
      average = (average * quantity + fill.price * fill.qty) / (quantity + fill.qty);
      quantity += fill.qty;
    } else {
      quantity -= fill.qty;
    }
  }
  return quantity > 0 ? { quantity, average } : null;
}

export function cutIndexAt(bars: readonly JournalBar[], at: number, tf: JournalTf): number {
  const day = dayOfMoment(at);
  let low = 0;
  let high = bars.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const bar = bars[middle]!;
    if (tf === "D" ? bar.day <= day : bar.t <= at) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

export interface DayRunning {
  readonly open: number | null;
  readonly high: number | null;
  readonly low: number | null;
  readonly price: number | null;
  readonly volume: number;
}

function insideFinished(grown: JournalBar, finished: JournalBar): JournalBar {
  const inside = (price: number) => Math.min(finished.h, Math.max(finished.l, price));
  return { ...grown, o: finished.o, h: Math.max(finished.o, inside(grown.h)), l: Math.min(finished.o, inside(grown.l)), c: inside(grown.c), v: Math.min(finished.v, grown.v) };
}

export function growingBar(
  bar: JournalBar,
  tf: JournalTf,
  at: number,
  minutes: readonly ReplayMinutePoint[],
  forming: FormingBar | null,
  running: DayRunning,
): JournalBar | null {
  if (bar.day !== dayOfMoment(at)) return null;
  if (tf === "D") {
    const { open, high, low, price, volume } = running;
    return open === null || high === null || low === null || price === null ? null : insideFinished({ ...bar, o: open, h: high, l: low, c: price, v: volume }, bar);
  }
  const until = Math.floor(secondOfMoment(at) / 60);
  const end = bar.minutes + tfStepMinutes(tf);
  let grown: JournalBar | null = null;
  const add = (o: number, h: number, l: number, c: number, v: number) => {
    grown = grown === null ? { ...bar, o, h, l, c, v } : { ...grown, h: Math.max(grown.h, h), l: Math.min(grown.l, l), c, v: grown.v + v };
  };
  for (const point of minutes) {
    if (point.minute < bar.minutes || point.minute >= Math.min(end, until)) continue;
    if (point.open === null || point.high === null || point.low === null || point.close === null) continue;
    add(point.open, point.high, point.low, point.close, point.volume);
  }
  if (forming !== null && forming.minute === until && forming.minute < end) add(forming.open, forming.high, forming.low, forming.close, forming.volume);
  return grown === null ? null : insideFinished(grown, bar);
}

export function awaitsFirstTrade(bar: JournalBar, tf: JournalTf, at: number, growing: JournalBar | null): boolean {
  if (growing !== null || bar.day !== dayOfMoment(at)) return false;
  return tf === "D" || secondOfMoment(at) < (bar.minutes + tfStepMinutes(tf)) * 60;
}

export function withinTrades(fills: readonly JournalFill[], held: boolean, day: string): boolean {
  const first = fills[0];
  const last = fills[fills.length - 1];
  return first !== undefined && last !== undefined && day >= first.day && (held || day <= last.day);
}

export interface BarWindow {
  readonly from: number;
  readonly to: number;
}

export const withinAnyTrade = (trades: readonly JournalTrade[], day: string): boolean =>
  trades.some((trade) => withinTrades(fillsInOrder([trade]), trade.held !== undefined, day));

export function barWindowOfDay(bars: readonly JournalBar[], day: string): BarWindow | null {
  const from = bars.findIndex((bar) => bar.day === day);
  return from < 0 ? null : { from, to: bars.findLastIndex((bar) => bar.day === day) };
}

const TAIL_BARS = 15;

export function barWindowOf(trades: readonly JournalTrade[], bars: readonly JournalBar[], tf: JournalTf): BarWindow | null {
  const fills = fillsInOrder(trades);
  const first = fills[0];
  const last = fills[fills.length - 1];
  if (first === undefined || last === undefined) return null;
  const from = bars.findIndex((bar) => bar.day === first.day);
  const exit = trades.some((trade) => trade.held !== undefined) ? bars.length - 1 : cutIndexAt(bars, momentOf(last), tf);
  if (from < 0 || exit < from) return null;
  if (tf === "D") return exit > from ? { from, to: exit } : null;
  return { from, to: Math.min(bars.length - 1, exit + TAIL_BARS) };
}
