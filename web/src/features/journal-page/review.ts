import { findBarIndexForFill } from "./journalChartOverlay";
import { formatPct, formatWon, tradePnl } from "./journalEngine";
import type { PatternConditionId, PatternIndex } from "./journalPatternConditions";
import type { JournalBar, JournalNote, JournalQuickFilter, JournalTf, JournalTrade } from "./journalTypes";

export function isReviewed(trade: JournalTrade, saved: JournalNote | undefined): boolean {
  if (saved === undefined) return false;
  return saved.memo.trim() !== "" || saved.tags.some((tag) => !trade.defaultTags.includes(tag));
}

export function matchesQuick(trade: JournalTrade, quick: JournalQuickFilter, reviewed: (trade: JournalTrade) => boolean): boolean {
  if (trade.held !== undefined && (quick === "intraday" || quick === "swing")) return false;
  if (quick === "intraday") return !trade.swing;
  if (quick === "swing") return trade.swing;
  if (quick === "scaled") return trade.styleIdx !== 0;
  if (quick === "unreviewed") return !reviewed(trade);
  return true;
}

export interface SpotRecord {
  readonly count: number;
  readonly wins: number;
  readonly pnl: number;
}

export function spotRecord(
  trades: readonly JournalTrade[],
  index: PatternIndex,
  condition: PatternConditionId,
  bin: string,
  afterCost: boolean,
): SpotRecord {
  let count = 0;
  let wins = 0;
  let pnl = 0;
  for (const trade of trades) {
    if (index.get(trade.id)?.get(condition) !== bin) continue;
    const result = tradePnl(trade, afterCost);
    count += 1;
    if (result > 0) wins += 1;
    pnl += result;
  }
  return { count, wins, pnl };
}

function afterSale(trade: JournalTrade, bars: readonly JournalBar[], tf: JournalTf): string | null {
  const lastSell = trade.sells[trade.sells.length - 1];
  if (tf === "D" || lastSell === undefined || trade.avgSell <= 0) return null;
  const exit = findBarIndexForFill(bars, lastSell, tf);
  if (exit < 0) return null;
  const later = bars.slice(exit + 1).filter((bar) => bar.day === lastSell.day);
  const last = later[later.length - 1];
  if (last === undefined) return null;
  const elapsed = last.minutes - lastSell.minutes;
  const high = Math.max(...later.map((bar) => bar.h));
  const low = Math.min(...later.map((bar) => bar.l));
  const rise = (high / trade.avgSell - 1) * 100;
  const fall = (low / trade.avgSell - 1) * 100;
  if (rise >= 0.5 && rise >= -fall) return `판 뒤 ${elapsed}분 사이 ${formatPct(rise)}까지 오름`;
  if (fall <= -0.5) return `판 뒤 ${elapsed}분 사이 ${formatPct(fall)}까지 내림`;
  return null;
}

function averaging(trade: JournalTrade): string | null {
  const first = trade.buys[0];
  if (first === undefined || trade.buys.length < 2) return null;
  const change = Math.round(trade.avgBuy - first.price);
  if (change === 0) return null;
  return change < 0
    ? `물타기로 평균 매수가 ${formatWon(change)}원`
    : `불타기로 평균 매수가 ${formatWon(change)}원`;
}

export function observations(
  trade: JournalTrade,
  periodTrades: readonly JournalTrade[],
  bars: readonly JournalBar[],
  tf: JournalTf,
  periodLabel: string,
  afterCost: boolean,
): readonly string[] {
  const out: (string | null)[] = [afterSale(trade, bars, tf), averaging(trade)];
  const high = trade.afterBuy?.high ?? 0;
  if (trade.held === undefined && high >= 1 && high - trade.exitRet >= 1) {
    out.push(`산 뒤 5분 안에 ${formatPct(high)}, 판 값은 ${formatPct(trade.exitRet)} (비용 빼기 전)`);
  }
  const same = periodTrades.filter((other) => other.code === trade.code);
  if (same.length > 1) {
    const sum = same.reduce((total, other) => total + tradePnl(other, afterCost), 0);
    out.push(`${periodLabel} 이 종목 ${same.length}번 · 합계 ${formatWon(sum)}원`);
  }
  return out.filter((line): line is string => line !== null);
}

export function appendToMemo(memo: string, line: string): string {
  if (memo.includes(line)) return memo;
  return memo.trim() === "" ? line : `${memo.replace(/\s+$/, "")}\n${line}`;
}

export function nextUnreviewed(
  ordered: readonly JournalTrade[],
  currentId: string,
  reviewed: (trade: JournalTrade) => boolean,
): JournalTrade | null {
  const at = ordered.findIndex((trade) => trade.id === currentId);
  const rotated = [...ordered.slice(at + 1), ...ordered.slice(0, Math.max(0, at))];
  return rotated.find((trade) => trade.id !== currentId && !reviewed(trade)) ?? null;
}
