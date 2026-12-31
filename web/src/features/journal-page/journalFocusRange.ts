import { findBarIndexForFill } from "./journalChartOverlay";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "./journalTypes";

export const RIGHT_OFFSET_BARS = 12;
const LEFT_EDGE_BARS = 1;

export interface FocusRange {
  readonly from: number;
  readonly to: number;
}

function paddedRange(lo: number, hi: number, tf: JournalTf): FocusRange {
  if (tf === "D") {
    const pad = Math.max(18, Math.round((hi - lo) * 0.8));
    return { from: lo - pad, to: hi + Math.max(10, Math.round(pad * 0.4)) };
  }
  const pad = Math.max(20, Math.round((hi - lo) * 0.6));
  const from = lo - pad;
  const to = hi + pad + 1;
  if (to - from >= 60) return { from, to };
  const mid = (from + to) / 2;
  return { from: mid - 30, to: mid + 30 };
}

const MAX_BARS_FROM_OPEN = 200;

export function withDayOpen(range: FocusRange, bars: readonly JournalBar[], trades: readonly JournalTrade[], tf: JournalTf): FocusRange {
  if (tf === "D") return range;
  const firstDay = trades.reduce((day, trade) => (trade.entryDay < day ? trade.entryDay : day), trades[0]?.entryDay ?? "");
  const open = bars.findIndex((bar) => bar.day === firstDay);
  if (open < 0 || range.to - open > MAX_BARS_FROM_OPEN) return range;
  return { from: Math.min(range.from, open - LEFT_EDGE_BARS), to: range.to };
}

const BARS_AFTER_FILL = 20;
const MIN_DAY_BARS = 60;

export function dayFocusRange(bars: readonly JournalBar[], fills: readonly JournalFill[], day: string, tf: JournalTf): FocusRange | null {
  const open = bars.findIndex((bar) => bar.day === day);
  if (open < 0) return null;
  const close = bars.findLastIndex((bar) => bar.day === day);
  const lastFill = Math.max(open, ...fills.filter((fill) => fill.day === day).map((fill) => findBarIndexForFill(bars, fill, tf)));
  return { from: open - LEFT_EDGE_BARS, to: Math.min(close, Math.max(lastFill + BARS_AFTER_FILL, open + MIN_DAY_BARS)) + 1 };
}

export function computeTradeFocusRange(
  bars: readonly JournalBar[],
  trades: readonly JournalTrade[],
  tf: JournalTf,
  hasOlder: boolean,
): FocusRange {
  const n = bars.length;
  if (n === 0 || trades.length === 0) return { from: 0, to: 1 };
  const marks = trades
    .flatMap((trade) => [trade.buys[0], trade.sells[trade.sells.length - 1]])
    .map((fill) => (fill === undefined ? -1 : findBarIndexForFill(bars, fill, tf)))
    .concat(trades.some((trade) => trade.held !== undefined) ? [n - 1] : [])
    .filter((index) => index >= 0);
  const lo = marks.length === 0 ? 0 : Math.min(...marks);
  const hi = marks.length === 0 ? n - 1 : Math.max(...marks);
  const range = paddedRange(lo, hi, tf);
  if (hasOlder) return range;
  return { from: Math.max(range.from, -LEFT_EDGE_BARS), to: Math.min(range.to, n - 1 + RIGHT_OFFSET_BARS) };
}
