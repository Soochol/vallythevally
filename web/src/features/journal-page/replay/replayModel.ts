import { findBarIndexForFill } from "../journalChartOverlay";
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
  if (first === undefined || last === undefined || tf === "D") return null;
  const entry = findBarIndexForFill(bars, first, tf);
  const exit = findBarIndexForFill(bars, last, tf);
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
  return { ...trade, buys, sells, qty, buyAmt, avgBuy: buyAmt / qty, gross, net: gross };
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
    return { lead: "여기서 팔았습니다", percent: trade.exitRet, won: trade.gross };
  }
  return { lead: "이때 팔았다면", percent: (held.gross / held.buyAmt) * 100, won: held.gross };
}
