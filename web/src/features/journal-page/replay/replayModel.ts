import { findBarIndexForFill } from "../journalChartOverlay";
import { minuteStamp } from "../rules/ruleEngine";
import type { JournalBar, JournalTf, JournalTrade } from "../journalTypes";

export const REPLAY_TAIL_BARS = 15;

export interface ReplayWindow {
  readonly entry: number;
  readonly exit: number;
  readonly end: number;
}

export function replayWindow(trade: JournalTrade, bars: readonly JournalBar[], tf: JournalTf): ReplayWindow | null {
  const first = trade.buys[0];
  const last = trade.sells[trade.sells.length - 1];
  if (first === undefined || tf === "D") return null;
  const entry = findBarIndexForFill(bars, first, tf);
  const exit = trade.held !== undefined ? bars.length - 1 : last === undefined ? -1 : findBarIndexForFill(bars, last, tf);
  if (entry < 0 || exit < entry) return null;
  return { entry, exit, end: Math.min(bars.length - 1, exit + REPLAY_TAIL_BARS) };
}

export function tradeAsOf(trade: JournalTrade, bars: readonly JournalBar[], tf: JournalTf, cut: number): JournalTrade | null {
  const seen = (fill: JournalTrade["buys"][number]) => {
    const index = findBarIndexForFill(bars, fill, tf);
    return index >= 0 && index <= cut;
  };
  const buys = trade.buys.filter(seen);
  const sells = trade.sells.filter(seen);
  const bar = bars[cut];
  if (buys.length === 0 || bar === undefined) return null;
  const qty = buys.reduce((sum, fill) => sum + fill.qty, 0);
  const buyAmt = buys.reduce((sum, fill) => sum + fill.price * fill.qty, 0);
  const sold = sells.reduce((sum, fill) => sum + fill.qty, 0);
  const sellAmt = sells.reduce((sum, fill) => sum + fill.price * fill.qty, 0);
  const gross = Math.round(sellAmt + (qty - sold) * bar.c - buyAmt);
  const { held, ...rest } = trade;
  return { ...rest, ...(held !== undefined && cut === bars.length - 1 ? { held } : {}), buys, sells, qty, buyAmt, avgBuy: buyAmt / qty, gross, net: gross };
}

export const AFTER_BUY_MINUTES = 5;

export interface ReplayKnowledge {
  readonly sold: boolean;
  readonly afterBuy: boolean;
}

export const EVERYTHING_KNOWN: ReplayKnowledge = { sold: true, afterBuy: true };

export function replayKnowledge(trade: JournalTrade, bars: readonly JournalBar[], tf: JournalTf, cut: number): ReplayKnowledge {
  const lastBuy = trade.buys[trade.buys.length - 1];
  const bar = bars[cut];
  const window = replayWindow(trade, bars, tf);
  if (lastBuy === undefined || bar === undefined || window === null) return EVERYTHING_KNOWN;
  return {
    sold: cut >= window.exit,
    afterBuy: minuteStamp(bar.day, bar.minutes) >= minuteStamp(lastBuy.day, lastBuy.minutes) + AFTER_BUY_MINUTES,
  };
}

export function shownPriceRange(bars: readonly JournalBar[], visible: { readonly from: number; readonly to: number }, cutTime: number) {
  const shown = bars.slice(Math.max(0, Math.floor(visible.from)), Math.max(0, Math.ceil(visible.to) + 1)).filter((bar) => bar.t <= cutTime);
  return shown.length === 0 ? null : { minValue: Math.min(...shown.map((bar) => bar.l)), maxValue: Math.max(...shown.map((bar) => bar.h)) };
}

export function replayFocusRange(entry: number, width: number) {
  const from = entry - (width * 2) / 3;
  return { from, to: from + width };
}

export interface ReplayStatus {
  readonly lead: string;
  readonly percent: number | null;
  readonly won: number | null;
}

export function replayStatus(trade: JournalTrade, bars: readonly JournalBar[], tf: JournalTf, cut: number): ReplayStatus {
  const window = replayWindow(trade, bars, tf);
  const bar = bars[cut];
  if (window === null || bar === undefined || cut < window.entry) return { lead: "사기 전", percent: null, won: null };
  if (cut > window.exit) return { lead: "판 값보다", percent: (bar.c / trade.avgSell - 1) * 100, won: null };
  const held = tradeAsOf(trade, bars, tf, cut);
  if (cut === window.exit || held === null) {
    return { lead: trade.held === undefined ? "여기서 팔았습니다" : "지금", percent: trade.exitRet, won: trade.gross };
  }
  return { lead: "이때 팔았다면", percent: (held.gross / held.buyAmt) * 100, won: held.gross };
}
