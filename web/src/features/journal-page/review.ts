import { findBarIndexForFill } from "./journalChartOverlay";
import { dayShortLabel, formatMinutes, formatPct, formatWon, parseDayUtcMs, formatUtcMsToDay, tradePnl } from "./journalEngine";
import type { PatternConditionId, PatternIndex } from "./journalPatternConditions";
import { salePnl, type OpenSale } from "./realizedTrades";
import type { JournalBar, JournalNote, JournalPeriodType, JournalQuickFilter, JournalTf, JournalTrade } from "./journalTypes";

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

export interface PnlBucket {
  readonly key: string;
  readonly label: string;
  readonly pnl: number;
  readonly count: number;
}

const DAY_MS = 86_400_000;

function calendarDays(from: string, to: string): readonly string[] {
  const out: string[] = [];
  for (let ms = parseDayUtcMs(from); ms <= parseDayUtcMs(to); ms += DAY_MS) out.push(formatUtcMsToDay(ms));
  return out;
}

const isWeekend = (day: string) => new Date(parseDayUtcMs(day)).getUTCDay() % 6 === 0;

export function pnlBuckets(
  trades: readonly JournalTrade[],
  range: readonly [string, string],
  periodType: JournalPeriodType,
  afterCost: boolean,
  sales: readonly OpenSale[] = [],
): readonly PnlBucket[] {
  if (periodType === "day") {
    return [...trades]
      .sort((left, right) => left.exitMin - right.exitMin)
      .map((trade) => ({ key: trade.id, label: formatMinutes(trade.exitMin), pnl: tradePnl(trade, afterCost), count: 1 }));
  }
  const monthly = periodType === "year" || periodType === "all";
  const keyOf = (day: string) => (monthly ? day.slice(0, 7) : day);
  const sums = new Map<string, { pnl: number; count: number }>();
  const add = (day: string, pnl: number) => {
    const key = keyOf(day);
    const held = sums.get(key) ?? { pnl: 0, count: 0 };
    sums.set(key, { pnl: held.pnl + pnl, count: held.count + 1 });
  };
  for (const trade of trades) add(trade.exitDay, tradePnl(trade, afterCost));
  for (const sale of sales) add(sale.day, salePnl(sale, afterCost));
  const traded = [...sums.keys()].sort();
  const first = traded[0];
  if (first === undefined) return [];
  const keys = monthly
    ? [...new Set(calendarDays(`${first}-01`, `${traded[traded.length - 1]!}-01`).map(keyOf))]
    : calendarDays(range[0], range[1]).filter((day) => !isWeekend(day) || sums.has(day));
  return keys.map((key) => ({
    key,
    label: monthly ? `${Number(key.slice(5, 7))}월` : dayShortLabel(key),
    pnl: sums.get(key)?.pnl ?? 0,
    count: sums.get(key)?.count ?? 0,
  }));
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
  if (rise >= 0.5 && rise >= -fall) return `판 뒤 ${elapsed}분 사이에 판 값보다 ${formatPct(rise)}까지 올랐습니다`;
  if (fall <= -0.5) return `판 뒤 ${elapsed}분 사이에 판 값보다 ${formatPct(fall)}까지 내렸습니다`;
  return null;
}

function averaging(trade: JournalTrade): string | null {
  const first = trade.buys[0];
  if (first === undefined || trade.buys.length < 2) return null;
  const change = Math.round(trade.avgBuy - first.price);
  if (change === 0) return null;
  return change < 0
    ? `내릴 때 더 사서 평균 매수가가 ${formatWon(-change, false)}원 낮아졌습니다`
    : `오를 때 더 사서 평균 매수가가 ${formatWon(change, false)}원 높아졌습니다`;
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
    out.push(`수수료·세금을 빼기 전 값으로, 산 뒤 5분 안에 ${formatPct(high)}까지 올랐는데 ${formatPct(trade.exitRet)}에 팔았습니다`);
  }
  const same = periodTrades.filter((other) => other.code === trade.code);
  if (same.length > 1) {
    const sum = same.reduce((total, other) => total + tradePnl(other, afterCost), 0);
    out.push(`${periodLabel}에 이 종목만 ${same.length}번 매매했고, 합계는 ${formatWon(sum)}원입니다`);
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
