import type { Venue } from "../../api/generated/Venue";
import { matchesPattern, parsePatternFilter, type PatternIndex } from "./journalPatternConditions";
import {
  HOLD_LABELS,
  PAIRS,
  RET_EDGES,
  RET_FULL,
  SESSIONS,
  STYLE_SHORT,
  type JournalBar,
  type JournalFill,
  type JournalFilterKey,
  type JournalFilters,
  type JournalNote,
  type JournalPeriod,
  type JournalPeriodGrain,
  type JournalPeriodType,
  type JournalSort,
  type JournalSummary,
  type JournalSymbolGroup,
  type JournalTf,
  type JournalTrade,
  type PeriodRowFlag,
  type PeriodSortKey,
  type PeriodTableRow,
  type StoredDayExecutions,
  type SymbolTableRow,
} from "./journalTypes";

export const MINUS = "−";
export const DOW_KO = ["일", "월", "화", "수", "목", "금", "토"] as const;
const FEE_RATE = 0.00015;
const TAX_RATE = 0.0018;
const SWING_LOOKBACK_DAYS = 14;

export const pad2 = (n: number): string => String(n).padStart(2, "0");
export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function formatWon(value: number, signed = true): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? MINUS : signed && rounded > 0 ? "+" : "";
  return `${sign}${Math.abs(rounded).toLocaleString("ko-KR")}`;
}

export function formatCompactWon(value: number, signed = true): string {
  const rounded = Math.round(value);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? MINUS : signed && rounded > 0 ? "+" : "";
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}억`;
  if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString("ko-KR")}만`;
  return `${sign}${abs.toLocaleString("ko-KR")}원`;
}

export function formatPct(value: number, digits = 2): string {
  const abs = Math.abs(value).toFixed(digits);
  const zero = Number(abs) === 0;
  const sign = value < 0 && !zero ? MINUS : value > 0 && !zero ? "+" : "";
  return `${sign}${abs}%`;
}

export function toneClass(value: number): "up" | "dn" | "" {
  if (value > 0) return "up";
  if (value < 0) return "dn";
  return "";
}

export function todayKstIso(): string {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 3600_000);
  return `${kst.getUTCFullYear()}-${pad2(kst.getUTCMonth() + 1)}-${pad2(kst.getUTCDate())}`;
}

export function parseDayUtcMs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1);
}

export function formatUtcMsToDay(ms: number): string {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function dayOfWeek(day: string): number {
  return new Date(parseDayUtcMs(day)).getUTCDay();
}

export function dayShortLabel(day: string): string {
  const [, m, d] = day.split("-").map(Number);
  return `${m ?? 1}.${pad2(d ?? 1)}`;
}

export function tradingDaysBetween(d0: string, d1: string): number {
  if (d0 === d1) return 0;
  let cur = parseDayUtcMs(d0);
  const end = parseDayUtcMs(d1);
  if (cur > end) return 0;
  let count = 0;
  while (cur < end) {
    cur += 864e5;
    const dow = new Date(cur).getUTCDay();
    if (dow >= 1 && dow <= 5) count += 1;
  }
  return count;
}

export function parseTimeToSeconds(raw: string): number {
  const clean = raw.replace(/\D/g, "");
  if (clean.length >= 6) {
    const h = Number(clean.slice(0, 2));
    const m = Number(clean.slice(2, 4));
    const s = Number(clean.slice(4, 6));
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return h * 3600 + m * 60 + s;
  }
  if (clean.length >= 4) {
    const h = Number(clean.slice(0, 2));
    const m = Number(clean.slice(2, 4));
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 3600 + m * 60;
  }
  const parts = raw.split(":").map(Number);
  return (parts[0] ?? 9) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
}

export function parseTimeToMinutes(raw: string): number {
  return Math.floor(parseTimeToSeconds(raw) / 60);
}

export function formatMinutes(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  return `${pad2(Math.floor(safe / 60))}:${pad2(safe % 60)}`;
}

export function slotIdxOf(minutes: number, venue: Venue): number {
  if (minutes < 540) return 0;
  if (minutes >= 935 || (venue === "nxt" && minutes >= 930)) return 7;
  if (minutes >= 920) return 6;
  if (minutes >= 810) return 5;
  if (minutes >= 690) return 4;
  if (minutes >= 600) return 3;
  if (minutes >= 570) return 2;
  return 1;
}

export function pairIdxOf(swing: boolean, venue: Venue, entrySlot: number, exitSlot: number): number {
  if (swing) return 2;
  if (venue === "nxt" || entrySlot === 0 || entrySlot === 7) return 6;
  if (entrySlot === 1 && exitSlot === 1) return 0;
  if (entrySlot === 1) return 1;
  if (entrySlot === 2 || entrySlot === 3) return 3;
  if (entrySlot === 4) return 4;
  return 5;
}

export function holdBucketOf(swing: boolean, holdDays: number, holdMin: number): number {
  if (swing) return holdDays <= 3 ? 4 : 5;
  if (holdMin <= 5) return 0;
  if (holdMin <= 30) return 1;
  if (holdMin <= 120) return 2;
  return 3;
}

export function retBucketOf(retPct: number): number {
  let i = 0;
  while (i < RET_EDGES.length && retPct >= RET_EDGES[i]!) i += 1;
  return i;
}

export function tfStepMinutes(tf: JournalTf): number {
  if (tf === "1") return 1;
  if (tf === "3") return 3;
  if (tf === "5") return 5;
  if (tf === "10") return 10;
  return 1440;
}

export function autoTfOf(trade: JournalTrade): JournalTf {
  if (trade.swing) return "D";
  if (trade.holdMin <= 15) return "1";
  if (trade.holdMin <= 40) return "3";
  if (trade.holdMin <= 120) return "5";
  return "10";
}

export function autoTfForTrades(trades: readonly JournalTrade[]): JournalTf {
  if (trades.length === 0) return "1";
  if (trades.length === 1) return autoTfOf(trades[0]!);
  if (trades.some((t) => t.swing)) return "D";
  let minEntry = Infinity;
  let maxExit = -Infinity;
  for (const t of trades) {
    if (t.entryMin < minEntry) minEntry = t.entryMin;
    if (t.exitMin > maxExit) maxExit = t.exitMin;
  }
  const span = Math.max(1, maxExit - minEntry);
  if (span <= 15) return "1";
  if (span <= 40) return "3";
  if (span <= 120) return "5";
  return "10";
}

export function buildDaySymbolGroups(
  trades: readonly JournalTrade[],
  sort: JournalSort,
  sortDir: 1 | -1,
  afterCost: boolean,
): readonly JournalSymbolGroup[] {
  const byKey = new Map<string, JournalTrade[]>();
  for (const trade of trades) {
    const key = `${trade.exitDay}|${trade.code}`;
    const list = byKey.get(key);
    if (list !== undefined) list.push(trade);
    else byKey.set(key, [trade]);
  }

  const groups: JournalSymbolGroup[] = [];
  for (const [key, list] of byKey.entries()) {
    const ordered = list.slice().sort((a, b) => a.entryOrd - b.entryOrd || a.exitOrd - b.exitOrd);
    const first = ordered[0]!;
    let net = 0;
    let buyAmt = 0;
    let sellAmt = 0;
    let cost = 0;
    let qty = 0;
    let wins = 0;
    let losses = 0;
    let latestExitOrd = -Infinity;
    let earliestEntryMin = Infinity;
    let latestExitMin = -Infinity;
    let hasSwing = false;
    let hasNxt = false;

    for (const t of ordered) {
      const p = tradePnl(t, afterCost);
      net += p;
      buyAmt += t.buyAmt;
      sellAmt += t.sellAmt;
      cost += t.cost;
      qty += t.qty;
      if (p > 0) wins += 1;
      else if (p < 0) losses += 1;
      if (t.exitOrd > latestExitOrd) latestExitOrd = t.exitOrd;
      if (t.entryMin < earliestEntryMin) earliestEntryMin = t.entryMin;
      if (t.exitMin > latestExitMin) latestExitMin = t.exitMin;
      if (t.swing) hasSwing = true;
      if (t.venue === "nxt") hasNxt = true;
    }

    groups.push({
      key,
      day: first.exitDay,
      code: first.code,
      name: first.name,
      trades: ordered,
      net,
      buyAmt,
      sellAmt,
      cost,
      qty,
      retPct: buyAmt > 0 ? (net / buyAmt) * 100 : 0,
      wins,
      losses,
      latestExitOrd,
      earliestEntryMin,
      latestExitMin,
      hasSwing,
      hasNxt,
    });
  }

  const keyVal =
    sort === "time"
      ? (g: JournalSymbolGroup) => g.latestExitOrd
      : sort === "pnl"
        ? (g: JournalSymbolGroup) => g.net
        : (g: JournalSymbolGroup) => g.retPct;

  groups.sort(
    (a, b) =>
      (keyVal(a) - keyVal(b)) * sortDir ||
      (a.latestExitOrd - b.latestExitOrd) * sortDir ||
      a.key.localeCompare(b.key),
  );
  return groups;
}

export function formatHoldDuration(trade: JournalTrade): string {
  if (trade.swing) return `${trade.holdDays}거래일`;
  if (trade.holdMin < 60) return `${trade.holdMin}분`;
  const h = Math.floor(trade.holdMin / 60);
  const m = trade.holdMin % 60;
  return m > 0 ? `${h}시간 ${m}분` : `${h}시간`;
}

export function tradePnl(trade: JournalTrade, afterCost: boolean): number {
  return afterCost ? trade.net : trade.gross;
}

export function tradeRetPct(trade: JournalTrade, afterCost: boolean): number {
  return trade.buyAmt > 0 ? (tradePnl(trade, afterCost) / trade.buyAmt) * 100 : 0;
}

export function resolveNote(trade: JournalTrade, notes: Record<string, JournalNote>): JournalNote {
  const saved = notes[trade.id];
  return {
    memo: saved?.memo !== undefined ? saved.memo : trade.defaultMemo,
    tags: saved?.tags !== undefined ? saved.tags : trade.defaultTags,
  };
}

export function buildRoundTrips(history: readonly StoredDayExecutions[]): readonly JournalTrade[] {
  interface RawFill {
    day: string;
    minutes: number;
    ord: number;
    code: string;
    name: string;
    side: "buy" | "sell";
    qty: number;
    price: number;
    orderNo: string;
    venue: Venue;
    mfePct: number | null;
    maePct: number | null;
    fillAt: number | null;
  }

  const allFills: RawFill[] = [];
  for (const dayEntry of history) {
    const dayMs = parseDayUtcMs(dayEntry.day);
    for (const ex of dayEntry.executions) {
      if (ex.quantity <= 0 || ex.price <= 0) continue;
      const seconds = parseTimeToSeconds(ex.time);
      const minutes = Math.floor(seconds / 60);
      allFills.push({
        day: dayEntry.day,
        minutes,
        ord: Math.floor(dayMs / 864e5) * 86400 + seconds,
        code: ex.code,
        name: ex.name,
        side: ex.side,
        qty: ex.quantity,
        price: ex.price,
        orderNo: ex.orderNo,
        venue: ex.venue,
        mfePct: ex.mfePct,
        maePct: ex.maePct,
        fillAt: ex.fillAt,
      });
    }
  }

  allFills.sort(
    (a, b) =>
      a.ord - b.ord ||
      a.orderNo.localeCompare(b.orderNo, undefined, { numeric: true }) ||
      (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1),
  );

  interface OpenLot {
    fill: JournalFill;
    rem: number;
    mfePct: number | null;
    maePct: number | null;
  }

  const queues = new Map<string, OpenLot[]>();
  interface PendingRoundTrip {
    code: string;
    name: string;
    venue: Venue;
    buys: JournalFill[];
    sells: JournalFill[];
    mfeCandidates: number[];
    maeCandidates: number[];
  }
  const active = new Map<string, PendingRoundTrip>();
  const trades: JournalTrade[] = [];

  const finalize = (rt: PendingRoundTrip, seq: number): JournalTrade => {
    const firstBuy = rt.buys[0]!;
    const lastSell = rt.sells[rt.sells.length - 1]!;
    const qty = rt.buys.reduce((s, f) => s + f.qty, 0);
    const buyAmt = rt.buys.reduce((s, f) => s + f.price * f.qty, 0);
    const sellAmt = rt.sells.reduce((s, f) => s + f.price * f.qty, 0);
    const fee = Math.floor((buyAmt + sellAmt) * FEE_RATE);
    const tax = Math.floor(sellAmt * TAX_RATE);
    const cost = fee + tax;
    const gross = sellAmt - buyAmt;
    const net = gross - cost;
    const avgBuy = qty > 0 ? buyAmt / qty : firstBuy.price;
    const avgSell = qty > 0 ? sellAmt / qty : lastSell.price;
    const exitRet = avgBuy > 0 ? (avgSell / avgBuy - 1) * 100 : 0;

    const swing = firstBuy.day !== lastSell.day;
    const holdDays = tradingDaysBetween(firstBuy.day, lastSell.day);
    const holdMin = swing ? Math.max(1, holdDays) * 390 : Math.max(1, lastSell.minutes - firstBuy.minutes);
    const holdBucket = holdBucketOf(swing, holdDays, holdMin);

    const styleIdx: 0 | 1 | 2 =
      rt.buys.length <= 1 ? 0 : rt.buys[1]!.price >= rt.buys[0]!.price ? 1 : 2;

    const entrySlot = slotIdxOf(firstBuy.minutes, rt.venue);
    const exitSlot = slotIdxOf(lastSell.minutes, rt.venue);
    const slotSet = new Set<number>();
    for (const f of rt.buys) slotSet.add(slotIdxOf(f.minutes, rt.venue));
    for (const f of rt.sells) slotSet.add(slotIdxOf(f.minutes, rt.venue));
    const pairIdx = pairIdxOf(swing, rt.venue, entrySlot, exitSlot);

    const allPrices = [...rt.buys.map((f) => f.price), ...rt.sells.map((f) => f.price)];
    const highRet = avgBuy > 0 ? (Math.max(...allPrices) / avgBuy - 1) * 100 : 0;
    const lowRet = avgBuy > 0 ? (Math.min(...allPrices) / avgBuy - 1) * 100 : 0;
    const mfe = rt.mfeCandidates.length > 0 ? Math.max(highRet, exitRet, ...rt.mfeCandidates) : Math.max(0, highRet, exitRet);
    const mae = rt.maeCandidates.length > 0 ? Math.min(lowRet, exitRet, ...rt.maeCandidates) : Math.min(0, lowRet, exitRet);

    const tags: string[] = [];
    if (swing) tags.push("스윙");
    if (entrySlot === 1 && net > 0) tags.push("돌파매매");
    if (entrySlot === 6) tags.push("종가베팅");
    if (styleIdx === 2 && net < 0) tags.push("손절지연");

    return {
      id: `${rt.code}:${firstBuy.day}:${firstBuy.orderNo}:${lastSell.orderNo}:${seq}`,
      code: rt.code,
      name: rt.name,
      venue: rt.venue,
      entryDay: firstBuy.day,
      exitDay: lastSell.day,
      entryMin: firstBuy.minutes,
      exitMin: lastSell.minutes,
      entryOrd: Math.floor(parseDayUtcMs(firstBuy.day) / 864e5) * 1440 + firstBuy.minutes,
      exitOrd: Math.floor(parseDayUtcMs(lastSell.day) / 864e5) * 1440 + lastSell.minutes,
      swing,
      holdDays,
      holdMin,
      holdBucket,
      buys: rt.buys,
      sells: rt.sells,
      qty,
      buyAmt,
      sellAmt,
      fee,
      tax,
      cost,
      gross,
      net,
      avgBuy,
      avgSell,
      mfe,
      mae,
      exitRet,
      styleIdx,
      entrySlot,
      exitSlot,
      fillSlots: [...slotSet],
      pairIdx,
      defaultTags: tags,
      defaultMemo: "",
      demoSeed: null,
    };
  };

  for (const f of allFills) {
    const q = queues.get(f.code) ?? [];
    if (!queues.has(f.code)) queues.set(f.code, q);

    if (f.side === "buy") {
      const fill: JournalFill = {
        side: "buy",
        day: f.day,
        minutes: f.minutes,
        timeLabel: formatMinutes(f.minutes),
        price: f.price,
        qty: f.qty,
        orderNo: f.orderNo,
        fillAt: f.fillAt,
      };
      q.push({ fill, rem: f.qty, mfePct: f.mfePct, maePct: f.maePct });
      continue;
    }

    let remSell = f.qty;
    while (remSell > 0 && q.length > 0) {
      const head = q[0]!;
      const matched = Math.min(remSell, head.rem);
      let rt = active.get(f.code);
      if (rt === undefined) {
        rt = { code: f.code, name: f.name, venue: f.venue, buys: [], sells: [], mfeCandidates: [], maeCandidates: [] };
        active.set(f.code, rt);
      }

      const lastBuy = rt.buys[rt.buys.length - 1];
      if (lastBuy !== undefined && lastBuy.orderNo === head.fill.orderNo && lastBuy.day === head.fill.day) {
        rt.buys[rt.buys.length - 1] = { ...lastBuy, qty: lastBuy.qty + matched };
      } else {
        rt.buys.push({ ...head.fill, qty: matched });
      }
      if (head.mfePct !== null) rt.mfeCandidates.push(head.mfePct);
      if (head.maePct !== null) rt.maeCandidates.push(head.maePct);

      const lastSell = rt.sells[rt.sells.length - 1];
      if (lastSell !== undefined && lastSell.orderNo === f.orderNo && lastSell.day === f.day) {
        rt.sells[rt.sells.length - 1] = { ...lastSell, qty: lastSell.qty + matched };
      } else {
        rt.sells.push({
          side: "sell",
          day: f.day,
          minutes: f.minutes,
          timeLabel: formatMinutes(f.minutes),
          price: f.price,
          qty: matched,
          orderNo: f.orderNo,
          fillAt: f.fillAt,
        });
      }
      if (f.mfePct !== null) rt.mfeCandidates.push(f.mfePct);
      if (f.maePct !== null) rt.maeCandidates.push(f.maePct);

      head.rem -= matched;
      remSell -= matched;
      if (head.rem === 0) q.shift();
      if (q.length === 0) {
        trades.push(finalize(rt, trades.length));
        active.delete(f.code);
      }
    }
  }

  for (const rt of active.values()) {
    if (rt.sells.length > 0) trades.push(finalize(rt, trades.length));
  }

  return trades.sort((a, b) => a.exitOrd - b.exitOrd);
}

export function computePeriodRange(
  period: JournalPeriod,
  allTrades: readonly JournalTrade[],
  today: string,
): readonly [string, string] {
  const anchor = period.anchor || today;
  if (period.type === "day") return [anchor, anchor];
  if (period.type === "all") {
    const first = allTrades[0]?.exitDay ?? anchor;
    const last = allTrades[allTrades.length - 1]?.exitDay ?? today;
    return [first <= today ? first : today, last >= today ? last : today];
  }
  const ms = parseDayUtcMs(anchor);
  const dt = new Date(ms);
  if (period.type === "week") {
    const dow = dt.getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const mon = ms + diffToMon * 864e5;
    const fri = mon + 4 * 864e5;
    return [formatUtcMsToDay(mon), formatUtcMsToDay(fri)];
  }
  if (period.type === "month") {
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    const first = Date.UTC(y, m, 1);
    const last = Date.UTC(y, m + 1, 0);
    return [formatUtcMsToDay(first), formatUtcMsToDay(last)];
  }
  const y = dt.getUTCFullYear();
  return [`${y}-01-01`, `${y}-12-31`];
}

function shiftIsoDay(day: string, deltaDays: number): string {
  return formatUtcMsToDay(parseDayUtcMs(day) + deltaDays * 864e5);
}

function latestWeekday(day: string): string {
  let ms = parseDayUtcMs(day);
  while (new Date(ms).getUTCDay() === 0 || new Date(ms).getUTCDay() === 6) {
    ms -= 864e5;
  }
  return formatUtcMsToDay(ms);
}

export function isPeriodAtToday(
  period: JournalPeriod,
  range: readonly [string, string],
  today: string,
): boolean {
  if (period.type === "all") return true;
  if (period.type === "week") {
    const [, currentWeekEnd] = computePeriodRange({ type: "week", anchor: today }, [], today);
    return range[1] >= currentWeekEnd;
  }
  if (period.type === "day") {
    return range[1] >= latestWeekday(today);
  }
  return range[1] >= today;
}

export function computeHistoryQueryRange(
  period: JournalPeriod,
  today: string,
): readonly [string, string] | null {
  if (period.type === "all") return null;
  const anchor = period.anchor || today;
  const ms = parseDayUtcMs(anchor);
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  if (period.type === "year") return [shiftIsoDay(`${y}-01-01`, -SWING_LOOKBACK_DAYS), `${y}-12-31`];
  const m = dt.getUTCMonth();
  const monthFirst = formatUtcMsToDay(Date.UTC(y, m, 1));
  const monthLast = formatUtcMsToDay(Date.UTC(y, m + 1, 0));
  if (period.type === "week") {
    const [weekStart, weekEnd] = computePeriodRange(period, [], today);
    const start = weekStart < monthFirst ? weekStart : monthFirst;
    const end = weekEnd > monthLast ? weekEnd : monthLast;
    return [shiftIsoDay(start, -SWING_LOOKBACK_DAYS), end];
  }
  return [shiftIsoDay(monthFirst, -SWING_LOOKBACK_DAYS), monthLast];
}

export function stepPeriodAnchor(period: JournalPeriod, dir: -1 | 1, today: string): string {
  const ms = parseDayUtcMs(period.anchor || today);
  const dt = new Date(ms);
  if (period.type === "day") {
    let next = ms + dir * 864e5;
    while (new Date(next).getUTCDay() === 0 || new Date(next).getUTCDay() === 6) next += dir * 864e5;
    const day = formatUtcMsToDay(next);
    return day > today ? today : day;
  }
  if (period.type === "week") {
    const day = formatUtcMsToDay(ms + dir * 7 * 864e5);
    return day > today ? today : day;
  }
  if (period.type === "month") {
    const next = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + dir, 15);
    const day = formatUtcMsToDay(next);
    return day > today ? today : day;
  }
  const nextYear = dt.getUTCFullYear() + dir;
  const day = `${nextYear}-06-15`;
  return day > today ? today : day;
}

export function formatPeriodLabel(period: JournalPeriod, range: readonly [string, string]): string {
  const [start, end] = range;
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  if (period.type === "day") {
    return `${sy}.${pad2(sm ?? 1)}.${pad2(sd ?? 1)} (${DOW_KO[dayOfWeek(start)]})`;
  }
  if (period.type === "week") {
    return sm === em ? `${sm}월 ${sd}일 – ${ed}일` : `${sm}월 ${sd}일 – ${em}월 ${ed}일`;
  }
  if (period.type === "month") return `${sy}년 ${sm}월`;
  if (period.type === "year") return `${sy}년`;
  return `${sy}.${pad2(sm ?? 1)} – ${ey}.${pad2(em ?? 1)}`;
}

export function parseMatrixCellKey(key: string): readonly [number, number] | null {
  const parts = key.split("-");
  if (parts.length !== 2) return null;
  const entry = Number(parts[0]);
  const exit = Number(parts[1]);
  if (!Number.isInteger(entry) || !Number.isInteger(exit)) return null;
  if (entry < 0 || entry >= SESSIONS.length || exit < 0 || exit > SESSIONS.length) return null;
  return [entry, exit];
}

export function matchesMatrixCell(trade: JournalTrade, key: string): boolean {
  const parsed = parseMatrixCellKey(key);
  if (parsed === null) return false;
  const [entry, exit] = parsed;
  if (trade.entrySlot !== entry) return false;
  return exit === SESSIONS.length ? trade.swing : !trade.swing && trade.exitSlot === exit;
}

export function matchTradeFilter(
  trade: JournalTrade,
  filters: JournalFilters,
  notes: Record<string, JournalNote>,
  afterCost: boolean,
  patterns: PatternIndex,
  exceptKey: JournalFilterKey | null = null,
): boolean {
  if (exceptKey !== "slot" && filters.slot !== null && !trade.fillSlots.includes(filters.slot)) return false;
  if (exceptKey !== "pair" && filters.pair !== null && trade.pairIdx !== filters.pair) return false;
  if (exceptKey !== "matrixCell" && filters.matrixCell !== null && !matchesMatrixCell(trade, filters.matrixCell)) return false;
  if (exceptKey !== "hold" && filters.hold !== null && trade.holdBucket !== filters.hold) return false;
  if (exceptKey !== "ret" && filters.ret !== null && retBucketOf(tradeRetPct(trade, afterCost)) !== filters.ret) return false;
  if (exceptKey !== "style" && filters.style !== null && trade.styleIdx !== filters.style) return false;
  if (exceptKey !== "tag" && filters.tag !== null && !resolveNote(trade, notes).tags.includes(filters.tag)) return false;
  if (exceptKey !== "sym" && filters.sym !== null && trade.code !== filters.sym) return false;
  if (exceptKey !== "pattern" && filters.pattern !== null && !matchesPattern(trade.id, filters.pattern, patterns)) return false;
  return true;
}

export function activeFilterTokens(
  filters: JournalFilters,
  symbolNames: ReadonlyMap<string, string>,
): readonly { readonly key: JournalFilterKey; readonly label: string }[] {
  const out: { readonly key: JournalFilterKey; readonly label: string }[] = [];
  if (filters.slot !== null) out.push({ key: "slot", label: `시간대 ${SESSIONS[filters.slot]?.short ?? ""}` });
  if (filters.pair !== null) out.push({ key: "pair", label: PAIRS[filters.pair]?.label ?? "" });
  if (filters.matrixCell !== null) {
    const parsed = parseMatrixCellKey(filters.matrixCell);
    if (parsed !== null) {
      const [entry, exit] = parsed;
      const entryLabel = SESSIONS[entry]?.short ?? "";
      const exitLabel = exit === SESSIONS.length ? "익일+" : (SESSIONS[exit]?.short ?? "");
      out.push({ key: "matrixCell", label: `${entryLabel} → ${exitLabel}` });
    }
  }
  if (filters.hold !== null) out.push({ key: "hold", label: `보유 ${HOLD_LABELS[filters.hold] ?? ""}` });
  if (filters.ret !== null) out.push({ key: "ret", label: `수익률 ${RET_FULL[filters.ret] ?? ""}` });
  if (filters.style !== null) out.push({ key: "style", label: STYLE_SHORT[filters.style] ?? "" });
  if (filters.tag !== null) out.push({ key: "tag", label: `#${filters.tag}` });
  if (filters.sym !== null) out.push({ key: "sym", label: symbolNames.get(filters.sym) ?? filters.sym });
  if (filters.pattern !== null) {
    const pattern = parsePatternFilter(filters.pattern);
    if (pattern !== null) out.push({ key: "pattern", label: `${pattern.condition.name} ${pattern.bin}` });
  }
  return out;
}

export function aggregateSummary(trades: readonly JournalTrade[], afterCost: boolean): JournalSummary {
  let buyAmt = 0;
  let sellAmt = 0;
  let fee = 0;
  let tax = 0;
  let wins = 0;
  let losses = 0;
  let winSum = 0;
  let lossSum = 0;
  let swingCount = 0;
  let cum = 0;
  let peak = 0;
  let mdd = 0;

  for (const t of trades) {
    buyAmt += t.buyAmt;
    sellAmt += t.sellAmt;
    fee += t.fee;
    tax += t.tax;
    if (t.swing) swingCount += 1;
    const p = tradePnl(t, afterCost);
    if (p > 0) {
      wins += 1;
      winSum += p;
    } else if (p < 0) {
      losses += 1;
      lossSum += p;
    }
    cum += p;
    if (cum > peak) peak = cum;
    if (cum - peak < mdd) mdd = cum - peak;
  }

  const cost = fee + tax;
  const net = sellAmt - buyAmt - (afterCost ? cost : 0);
  const avgWin = wins > 0 ? winSum / wins : 0;
  const avgLoss = losses > 0 ? lossSum / losses : 0;
  const winRate = trades.length > 0 ? (wins / trades.length) * 100 : 0;
  const rr = avgLoss < 0 ? avgWin / Math.abs(avgLoss) : avgWin > 0 ? 9.99 : 0;

  return {
    count: trades.length,
    buyAmt,
    sellAmt,
    fee,
    tax,
    cost,
    net,
    retPct: buyAmt > 0 ? (net / buyAmt) * 100 : 0,
    wins,
    losses,
    winRate,
    avgWin,
    avgLoss,
    rr,
    swingCount,
    mdd,
  };
}

const ALLOWED_PERIOD_GRAINS: Record<JournalPeriodType, readonly JournalPeriodGrain[]> = {
  day: ["day"],
  week: ["day"],
  month: ["day", "week"],
  year: ["day", "week", "month"],
  all: ["day", "week", "month", "year"],
};

const NEXT_DRILL_GRAIN: Record<JournalPeriodGrain, JournalPeriodGrain | null> = {
  year: "month",
  month: "week",
  week: "day",
  day: null,
};

export function allowedPeriodGrains(periodType: JournalPeriodType): readonly JournalPeriodGrain[] {
  return ALLOWED_PERIOD_GRAINS[periodType];
}

export function defaultPeriodGrain(periodType: JournalPeriodType): JournalPeriodGrain {
  return periodType === "year" || periodType === "all" ? "month" : "day";
}

export function nextDrillGrain(grain: JournalPeriodGrain): JournalPeriodGrain | null {
  return NEXT_DRILL_GRAIN[grain];
}

export function isWeekday(day: string): boolean {
  const dow = dayOfWeek(day);
  return dow >= 1 && dow <= 5;
}

export function mondayOf(day: string): string {
  const dow = dayOfWeek(day);
  return shiftIsoDay(day, dow === 0 ? -6 : 1 - dow);
}

export function weekNameOf(mondayDay: string): string {
  const [, m, d] = mondayDay.split("-").map(Number);
  return `${m ?? 1}월 ${Math.floor(((d ?? 1) - 1) / 7) + 1}주`;
}

function firstWeekdayAtOrAfter(day: string): string {
  let cur = day;
  while (!isWeekday(cur)) cur = shiftIsoDay(cur, 1);
  return cur;
}

function bucketStartOf(grain: JournalPeriodGrain, day: string): string {
  switch (grain) {
    case "day":
      return day;
    case "week":
      return mondayOf(day);
    case "month":
      return `${day.slice(0, 7)}-01`;
    case "year":
      return `${day.slice(0, 4)}-01-01`;
    default: {
      const _exhaustive: never = grain;
      return _exhaustive;
    }
  }
}

function bucketKeyOf(grain: JournalPeriodGrain, startDay: string): string {
  switch (grain) {
    case "day":
    case "week":
      return startDay;
    case "month":
      return startDay.slice(0, 7);
    case "year":
      return startDay.slice(0, 4);
    default: {
      const _exhaustive: never = grain;
      return _exhaustive;
    }
  }
}

function bucketEndOf(grain: JournalPeriodGrain, startDay: string): string {
  switch (grain) {
    case "day":
      return startDay;
    case "week":
      return shiftIsoDay(startDay, 4);
    case "month": {
      const y = Number(startDay.slice(0, 4));
      const m = Number(startDay.slice(5, 7));
      return formatUtcMsToDay(Date.UTC(y, m, 0));
    }
    case "year":
      return `${startDay.slice(0, 4)}-12-31`;
    default: {
      const _exhaustive: never = grain;
      return _exhaustive;
    }
  }
}

function nextBucketStart(grain: JournalPeriodGrain, startDay: string): string {
  switch (grain) {
    case "day": {
      let next = shiftIsoDay(startDay, 1);
      while (!isWeekday(next)) next = shiftIsoDay(next, 1);
      return next;
    }
    case "week":
      return shiftIsoDay(startDay, 7);
    case "month": {
      const y = Number(startDay.slice(0, 4));
      const m = Number(startDay.slice(5, 7));
      return formatUtcMsToDay(Date.UTC(y, m, 1));
    }
    case "year":
      return `${Number(startDay.slice(0, 4)) + 1}-01-01`;
    default: {
      const _exhaustive: never = grain;
      return _exhaustive;
    }
  }
}

function bucketLabelOf(grain: JournalPeriodGrain, startDay: string, multiYear: boolean): string {
  const [y, m, d] = startDay.split("-").map(Number);
  switch (grain) {
    case "day":
      return `${multiYear ? `${y}.` : ""}${m ?? 1}월 ${d ?? 1}일 ${DOW_KO[dayOfWeek(startDay)]}`;
    case "week":
      return `${multiYear ? `${y}년 ` : ""}${weekNameOf(startDay)} · ${dayShortLabel(startDay)}–${dayShortLabel(shiftIsoDay(startDay, 4))}`;
    case "month":
      return `${y}년 ${m ?? 1}월`;
    case "year":
      return `${y}년`;
    default: {
      const _exhaustive: never = grain;
      return _exhaustive;
    }
  }
}

export function buildPeriodSparkline(
  trades: readonly JournalTrade[],
  periodType: JournalPeriodType,
  afterCost: boolean,
): readonly number[] {
  if (trades.length === 0) return [];
  if (periodType === "day") {
    const ordered = trades.slice().sort((a, b) => a.exitOrd - b.exitOrd);
    let cum = 0;
    return [0, ...ordered.map((t) => (cum += tradePnl(t, afterCost)))];
  }
  const byDay = new Map<string, number>();
  for (const t of trades) {
    byDay.set(t.exitDay, (byDay.get(t.exitDay) ?? 0) + tradePnl(t, afterCost));
  }
  const days = [...byDay.keys()].sort();
  let cum = 0;
  return [0, ...days.map((d) => (cum += byDay.get(d)!))];
}

const PERIOD_SORT_ACCESSOR: Record<PeriodSortKey, (row: PeriodTableRow) => number | string> = {
  time: (r) => r.startDay,
  n: (r) => r.summary.count,
  win: (r) => (r.summary.count > 0 ? r.summary.winRate : -1),
  buy: (r) => r.summary.buyAmt,
  sell: (r) => r.summary.sellAmt,
  cost: (r) => r.summary.cost,
  pnl: (r) => r.summary.net,
  ret: (r) => (r.summary.buyAmt > 0 ? r.summary.retPct : -Infinity),
  cum: (r) => r.cumPnl,
  rr: (r) => (r.summary.count > 0 ? r.summary.rr : -1),
  avg: (r) => (r.summary.wins > 0 ? r.summary.avgWin : -Infinity),
  mdd: (r) => r.summary.mdd,
};

export interface BuildPeriodPnlRowsInput {
  readonly trades: readonly JournalTrade[];
  readonly periodType: JournalPeriodType;
  readonly grain: JournalPeriodGrain;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly afterCost: boolean;
  readonly showEmpty: boolean;
  readonly sortKey: PeriodSortKey;
  readonly sortDir: 1 | -1;
}

export function buildPeriodPnlRows({
  trades,
  periodType,
  grain,
  range,
  today,
  afterCost,
  showEmpty,
  sortKey,
  sortDir,
}: BuildPeriodPnlRowsInput): readonly PeriodTableRow[] {
  const byStart = new Map<string, JournalTrade[]>();
  for (const t of trades) {
    const startDay = bucketStartOf(grain, t.exitDay);
    const list = byStart.get(startDay);
    if (list !== undefined) list.push(t);
    else byStart.set(startDay, [t]);
  }

  const effectiveEnd = range[1] > today ? today : range[1];
  if (showEmpty && range[0] <= effectiveEnd) {
    const firstValidDay = grain === "day" || grain === "week" ? firstWeekdayAtOrAfter(range[0]) : range[0];
    if (firstValidDay <= effectiveEnd) {
      let cur = bucketStartOf(grain, firstValidDay);
      while (cur <= effectiveEnd) {
        if (!byStart.has(cur)) byStart.set(cur, []);
        cur = nextBucketStart(grain, cur);
      }
    }
  }

  const startDays = [...byStart.keys()].sort();
  const multiYear = range[0].slice(0, 4) !== range[1].slice(0, 4);
  let cumPnl = 0;

  const rows: PeriodTableRow[] = startDays.map((startDay) => {
    const list = byStart.get(startDay)!;
    const summary = aggregateSummary(list, afterCost);
    cumPnl += summary.net;
    const endDay = bucketEndOf(grain, startDay);
    const isLive = grain !== "day" && startDay <= today && endDay >= today;
    const isPartial = grain === "week" && periodType !== "all" && (startDay < range[0] || endDay > range[1]);
    const flag: PeriodRowFlag | null = isLive ? "live" : isPartial ? "partial" : null;
    const spark = buildPeriodSparkline(list, grain, afterCost);
    return {
      key: bucketKeyOf(grain, startDay),
      startDay,
      endDay,
      anchorDay: startDay,
      label: bucketLabelOf(grain, startDay, multiYear),
      summary,
      cumPnl,
      spark,
      flag,
    };
  });

  const accessor = PERIOD_SORT_ACCESSOR[sortKey];
  rows.sort((a, b) => {
    const va = accessor(a);
    const vb = accessor(b);
    const primary = va < vb ? -1 : va > vb ? 1 : 0;
    return primary * sortDir || a.startDay.localeCompare(b.startDay) * sortDir;
  });

  return rows;
}

export function buildSymbolTableRows(
  trades: readonly JournalTrade[],
  afterCost: boolean,
): readonly SymbolTableRow[] {
  const byCode = new Map<string, { name: string; list: JournalTrade[] }>();
  for (const t of trades) {
    const existing = byCode.get(t.code);
    if (existing !== undefined) existing.list.push(t);
    else byCode.set(t.code, { name: t.name, list: [t] });
  }
  const rows: SymbolTableRow[] = [...byCode.entries()].map(([code, g]) => ({
    code,
    name: g.name,
    summary: aggregateSummary(g.list, afterCost),
  }));
  rows.sort((a, b) => b.summary.net - a.summary.net || a.code.localeCompare(b.code));
  return rows;
}

export interface CalendarCell {
  readonly day: string;
  readonly dayNum: number;
  readonly pnl: number;
  readonly count: number;
  readonly inRange: boolean;
}

export interface CalendarWeekRow {
  readonly cells: readonly (CalendarCell | null)[];
  readonly weekPnl: number;
  readonly weekCount: number;
}

export function buildCalendarWeeks(
  anchorDay: string,
  range: readonly [string, string],
  trades: readonly JournalTrade[],
  afterCost: boolean,
): { readonly year: number; readonly month: number; readonly weeks: readonly CalendarWeekRow[]; readonly maxAbs: number; readonly winDays: number; readonly lossDays: number } {
  const [yStr, mStr] = anchorDay.split("-");
  const year = Number(yStr) || 2026;
  const month = Number(mStr) || 11;
  const prefix = `${year}-${pad2(month)}-`;

  const byDay = new Map<string, { pnl: number; count: number }>();
  for (const t of trades) {
    if (!t.exitDay.startsWith(prefix)) continue;
    const cur = byDay.get(t.exitDay) ?? { pnl: 0, count: 0 };
    cur.pnl += tradePnl(t, afterCost);
    cur.count += 1;
    byDay.set(t.exitDay, cur);
  }

  const vals = [...byDay.values()];
  const maxAbs = Math.max(1, ...vals.map((x) => Math.abs(x.pnl)));
  const winDays = vals.filter((x) => x.pnl > 0).length;
  const lossDays = vals.filter((x) => x.pnl < 0).length;

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const rawWeeks: (CalendarCell | null)[][] = [];
  for (let d = 1; d <= daysInMonth; d += 1) {
    const iso = `${year}-${pad2(month)}-${pad2(d)}`;
    const dow = dayOfWeek(iso);
    if (dow < 1 || dow > 5) continue;
    if (rawWeeks.length === 0 || dow === 1) rawWeeks.push([null, null, null, null, null]);
    const info = byDay.get(iso);
    rawWeeks[rawWeeks.length - 1]![dow - 1] = {
      day: iso,
      dayNum: d,
      pnl: info?.pnl ?? 0,
      count: info?.count ?? 0,
      inRange: iso >= range[0] && iso <= range[1],
    };
  }

  const weeks: CalendarWeekRow[] = rawWeeks.map((cells) => {
    let weekPnl = 0;
    let weekCount = 0;
    for (const c of cells) {
      if (c !== null && c.count > 0) {
        weekPnl += c.pnl;
        weekCount += c.count;
      }
    }
    return { cells, weekPnl, weekCount };
  });

  return { year, month, weeks, maxAbs, winDays, lossDays };
}

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function tickUnit(price: number): number {
  if (price < 2000) return 1;
  if (price < 5000) return 5;
  if (price < 20000) return 10;
  if (price < 50000) return 50;
  if (price < 200000) return 100;
  if (price < 500000) return 500;
  return 1000;
}

export function snapTick(price: number): number {
  const unit = tickUnit(price);
  return Math.max(unit, Math.round(price / unit) * unit);
}

const DEMO_SYMS: readonly [string, string, number, number, number][] = [
  ["012450", "한화에어로스페이스", 365000, 0.55, 2.8],
  ["196170", "알테오젠", 334000, 0.42, 2.6],
  ["267260", "HD현대일렉트릭", 358000, 0.5, 2.4],
  ["000660", "SK하이닉스", 192000, 0.22, 2.6],
  ["005930", "삼성전자", 59400, -0.18, 2.2],
  ["042700", "한미반도체", 112000, 0.12, 1.9],
  ["064350", "현대로템", 62400, 0.48, 2.0],
  ["247540", "에코프로비엠", 154000, -0.62, 2.0],
  ["003230", "삼양식품", 602000, 0.16, 1.5],
  ["034020", "두산에너빌리티", 22400, -0.25, 1.6],
];

export function generateDemoTrades(anchorToday: string): readonly JournalTrade[] {
  const tradingDays: string[] = [];
  const endMs = parseDayUtcMs(anchorToday);
  const startMs = endMs - 365 * 864e5;
  for (let ms = startMs; ms <= endMs; ms += 864e5) {
    const dow = new Date(ms).getUTCDay();
    if (dow >= 1 && dow <= 5) tradingDays.push(formatUtcMsToDay(ms));
  }
  const todayIdx = tradingDays.length - 1;
  if (todayIdx < 5) return [];

  const R = seededRng(2026112709);
  const pickW = (weights: readonly number[]): number => {
    let u = R() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < weights.length; i += 1) {
      u -= weights[i]!;
      if (u <= 0) return i;
    }
    return weights.length - 1;
  };
  const sessW = [0.05, 0.32, 0.15, 0.16, 0.11, 0.11, 0.04, 0.06];
  const sessBias = [0.65, 2.35, 1.3, 0.55, -0.95, -0.75, -0.2, -0.65];
  const sessRange: readonly [number, number][] = [
    [490, 528],
    [542, 567],
    [571, 597],
    [602, 684],
    [692, 800],
    [815, 910],
    [920, 926],
    [950, 1002],
  ];

  const trades: JournalTrade[] = [];
  const recentMonth = anchorToday.slice(0, 7);

  for (let di = 0; di <= todayIdx; di += 1) {
    const day = tradingDays[di]!;
    const isRecent = day.startsWith(recentMonth);
    const u = R();
    let count: number;
    if (di === todayIdx) count = 5;
    else if (di === todayIdx - 1) count = 3;
    else if (isRecent) count = u < 0.16 ? 0 : u < 0.45 ? 1 : u < 0.78 ? 2 : 3;
    else count = u < 0.65 ? 0 : u < 0.9 ? 1 : 2;

    const symWeights = DEMO_SYMS.map((s) => s[4]);
    for (let j = 0; j < count; j += 1) {
      const si = pickW(symWeights);
      symWeights[si] = 0;
      const sym = DEMO_SYMS[si]!;
      const sIdx = di === todayIdx && j === 0 ? 1 : di === todayIdx && j === 4 ? 7 : pickW(sessW);
      const venue: Venue = sIdx === 0 || sIdx === 7 ? "nxt" : "krx";
      const [loM, hiM] = sessRange[sIdx]!;
      const em = loM + Math.floor(R() * Math.max(1, hiM - loM));
      const swing = venue === "krx" && di < todayIdx - 1 && (R() < 0.18 || (di === todayIdx - 2 && j === 0));
      const d1Idx = swing ? Math.min(todayIdx, di + 1 + Math.floor(R() * 4)) : di;
      const exitDay = tradingDays[d1Idx]!;
      const xm = swing
        ? 548 + Math.floor(R() * 210)
        : sIdx === 0
          ? Math.min(538, em + 5 + Math.floor(R() * 18))
          : sIdx === 7
            ? Math.min(1018, em + 8 + Math.floor(R() * 30))
            : Math.min(929, em + 4 + Math.floor(R() * (R() < 0.55 ? 25 : 95)));

      const basePx = snapTick(sym[2] * (0.88 + R() * 0.24));
      const bias = (sessBias[sIdx]! + sym[3] + (swing ? 2.1 : 0)) / 100;
      const noise = (R() + R() - 1) * 0.028;
      const retMove = bias + noise;
      const exitPx = snapTick(basePx * (1 + retMove));
      const scaleBuy = R() < 0.34;
      const secondPx = snapTick(basePx * (1 + (retMove >= 0 ? 0.008 : -0.009)));
      const budget = (420 + Math.floor(R() * 980)) * 10000;
      const totalQty = Math.max(6, Math.round(budget / basePx));
      const q1 = scaleBuy ? Math.ceil(totalQty * 0.6) : totalQty;
      const q2 = totalQty - q1;

      const buys: JournalFill[] = [
        { side: "buy", day, minutes: em, timeLabel: formatMinutes(em), price: basePx, qty: q1, orderNo: `D${di}${j}B1`, fillAt: null },
        ...(scaleBuy && q2 > 0
          ? [{ side: "buy" as const, day, minutes: Math.min(xm - 1, em + 4), timeLabel: formatMinutes(Math.min(xm - 1, em + 4)), price: secondPx, qty: q2, orderNo: `D${di}${j}B2`, fillAt: null }]
          : []),
      ];
      const sells: JournalFill[] = [
        { side: "sell", day: exitDay, minutes: xm, timeLabel: formatMinutes(xm), price: exitPx, qty: totalQty, orderNo: `D${di}${j}S1`, fillAt: null },
      ];

      const buyAmt = buys.reduce((s, f) => s + f.price * f.qty, 0);
      const sellAmt = sells.reduce((s, f) => s + f.price * f.qty, 0);
      const fee = Math.floor((buyAmt + sellAmt) * FEE_RATE);
      const tax = Math.floor(sellAmt * TAX_RATE);
      const cost = fee + tax;
      const gross = sellAmt - buyAmt;
      const net = gross - cost;
      const avgBuy = buyAmt / totalQty;
      const avgSell = sellAmt / totalQty;
      const exitRet = (avgSell / avgBuy - 1) * 100;
      const mfe = Math.max(exitRet, 0) + R() * 1.4;
      const mae = Math.min(exitRet, 0) - R() * 1.1;
      const styleIdx: 0 | 1 | 2 = buys.length <= 1 ? 0 : buys[1]!.price >= buys[0]!.price ? 1 : 2;
      const holdDays = d1Idx - di;
      const holdMin = swing ? holdDays * 390 : Math.max(1, xm - em);
      const entrySlot = slotIdxOf(em, venue);
      const exitSlot = slotIdxOf(xm, venue);
      const tags: string[] = [];
      if (swing) tags.push("스윙");
      if (entrySlot === 1 && net > 0) tags.push("돌파매매");
      else if (entrySlot === 2 && net > 0) tags.push("눌림목");
      if (styleIdx === 2 && net < 0) tags.push("손절지연");
      else if (net < 0) tags.push("추격매수");
      if (net > 0 && styleIdx !== 2) tags.push("원칙준수");

      trades.push({
        id: `demo:${di}:${j}:${sym[0]}`,
        code: sym[0],
        name: sym[1],
        venue,
        entryDay: day,
        exitDay,
        entryMin: em,
        exitMin: xm,
        entryOrd: Math.floor(parseDayUtcMs(day) / 864e5) * 1440 + em,
        exitOrd: Math.floor(parseDayUtcMs(exitDay) / 864e5) * 1440 + xm,
        swing,
        holdDays,
        holdMin,
        holdBucket: holdBucketOf(swing, holdDays, holdMin),
        buys,
        sells,
        qty: totalQty,
        buyAmt,
        sellAmt,
        fee,
        tax,
        cost,
        gross,
        net,
        avgBuy,
        avgSell,
        mfe,
        mae,
        exitRet,
        styleIdx,
        entrySlot,
        exitSlot,
        fillSlots: [...new Set([entrySlot, exitSlot])],
        pairIdx: pairIdxOf(swing, venue, entrySlot, exitSlot),
        defaultTags: tags,
        defaultMemo: isRecent ? (swing ? "일봉 추세 지지 확인 후 스윙 진입" : net >= 0 ? "시초 수급 돌파 확인 후 청산" : "기준선 이탈 구간 정리") : "",
        demoSeed: Math.floor(R() * 4294967295),
      });
    }
  }

  return trades.sort((a, b) => a.exitOrd - b.exitOrd);
}

export function resolveTradesVenue(trades: readonly JournalTrade[]): Venue {
  const first = trades[0]?.venue ?? "combined";
  for (let i = 1; i < trades.length; i += 1) {
    if (trades[i]!.venue !== first) return "combined";
  }
  return first;
}

interface DemoPriceAnchor {
  closePrice: number;
  minPrice: number;
  maxPrice: number;
}

function recordDemoAnchor(map: Map<string, DemoPriceAnchor>, key: string, price: number): void {
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, { closePrice: price, minPrice: price, maxPrice: price });
    return;
  }
  existing.closePrice = price;
  if (price < existing.minPrice) existing.minPrice = price;
  if (price > existing.maxPrice) existing.maxPrice = price;
}

export function synthesizeDemoBars(trades: readonly JournalTrade[], tf: JournalTf): readonly JournalBar[] {
  if (trades.length === 0) return [];
  const primary = trades[0]!;
  const combinedSeed = trades.reduce((acc, t) => (acc ^ (t.demoSeed ?? 1234567)) >>> 0, 0) || 1234567;
  const tfSalt = tf === "D" ? 911 : tf === "10" ? 1009 : tf === "5" ? 505 : tf === "3" ? 303 : 101;
  const r = seededRng(combinedSeed ^ tfSalt);
  const allFills = trades
    .flatMap((t) => [...t.buys, ...t.sells])
    .sort((a, b) => a.day.localeCompare(b.day) || a.minutes - b.minutes);
  const basePx = allFills[0]?.price ?? primary.avgBuy;
  const totalNet = trades.reduce((sum, t) => sum + t.net, 0);

  if (tf === "D") {
    let minEntryDay = primary.entryDay;
    let maxExitDay = primary.exitDay;
    for (const t of trades) {
      if (t.entryDay < minEntryDay) minEntryDay = t.entryDay;
      if (t.exitDay > maxExitDay) maxExitDay = t.exitDay;
    }
    for (const f of allFills) {
      if (f.day < minEntryDay) minEntryDay = f.day;
      if (f.day > maxExitDay) maxExitDay = f.day;
    }

    const preDays = 28;
    const postDays = 6;
    const days: string[] = [];
    let curMs = parseDayUtcMs(minEntryDay);
    let back = preDays;
    while (back > 0) {
      curMs -= 864e5;
      const dow = new Date(curMs).getUTCDay();
      if (dow >= 1 && dow <= 5) {
        days.unshift(formatUtcMsToDay(curMs));
        back -= 1;
      }
    }
    days.push(minEntryDay);
    curMs = parseDayUtcMs(minEntryDay);
    const maxExitMs = parseDayUtcMs(maxExitDay);
    while (curMs < maxExitMs) {
      curMs += 864e5;
      const dow = new Date(curMs).getUTCDay();
      const iso = formatUtcMsToDay(curMs);
      if ((dow >= 1 && dow <= 5) || iso === maxExitDay) {
        days.push(iso);
      }
    }
    let fwd = postDays;
    while (fwd > 0) {
      curMs += 864e5;
      const dow = new Date(curMs).getUTCDay();
      if (dow >= 1 && dow <= 5) {
        days.push(formatUtcMsToDay(curMs));
        fwd -= 1;
      }
    }

    const anchorsByDay = new Map<string, DemoPriceAnchor>();
    for (const f of allFills) recordDemoAnchor(anchorsByDay, f.day, f.price);
    const anchorIndices: { readonly idx: number; readonly price: number }[] = [];
    for (let i = 0; i < days.length; i += 1) {
      const anchor = anchorsByDay.get(days[i]!);
      if (anchor !== undefined) anchorIndices.push({ idx: i, price: anchor.closePrice });
    }

    const bars: JournalBar[] = [];
    const scale = basePx * 0.015;
    let px = snapTick(basePx * (totalNet >= 0 ? 0.92 : 1.06));
    let nextAnchorPos = 0;
    for (let i = 0; i < days.length; i += 1) {
      while (nextAnchorPos < anchorIndices.length && anchorIndices[nextAnchorPos]!.idx < i) {
        nextAnchorPos += 1;
      }
      const nextAnchor = anchorIndices[nextAnchorPos];
      const day = days[i]!;
      const exactAnchor = anchorsByDay.get(day);
      const o = px;
      const drift = nextAnchor !== undefined ? (nextAnchor.price - px) / Math.max(1, nextAnchor.idx - i + 1) : 0;
      const c = exactAnchor !== undefined ? exactAnchor.closePrice : snapTick(o + drift + (r() - 0.5) * scale * 1.8);
      const rawH = snapTick(Math.max(o, c) + r() * scale * 0.9);
      const rawL = snapTick(Math.min(o, c) - r() * scale * 0.9);
      const h = exactAnchor !== undefined ? Math.max(rawH, exactAnchor.maxPrice) : rawH;
      const l = exactAnchor !== undefined ? Math.min(rawL, exactAnchor.minPrice) : rawL;
      bars.push({ t: Math.floor(parseDayUtcMs(day) / 1000) - 9 * 3600, o, h, l, c, v: Math.round(800 + r() * 2400), day, minutes: 540 });
      px = c;
    }
    return bars;
  }

  const step = tfStepMinutes(tf);
  const preCount = 18;
  const postCount = 14;
  const dayRanges = new Map<string, { minM: number; maxM: number }>();
  const includeMinute = (day: string, minutes: number) => {
    const existing = dayRanges.get(day);
    if (existing === undefined) {
      dayRanges.set(day, { minM: minutes, maxM: minutes });
      return;
    }
    if (minutes < existing.minM) existing.minM = minutes;
    if (minutes > existing.maxM) existing.maxM = minutes;
  };
  for (const f of allFills) {
    includeMinute(f.day, f.minutes);
  }
  if (dayRanges.size === 0) {
    for (const t of trades) {
      includeMinute(t.exitDay, t.entryMin);
      includeMinute(t.exitDay, t.exitMin);
    }
  }

  const sortedDays = [...dayRanges.keys()].sort();
  const slots: { readonly day: string; readonly dayMs: number; readonly minutes: number }[] = [];
  for (const day of sortedDays) {
    const { minM, maxM } = dayRanges.get(day)!;
    const minBucket = Math.floor(minM / step) * step;
    const maxBucket = Math.max(minBucket + step, Math.floor(maxM / step) * step);
    const startM = Math.min(minBucket, Math.max(480, minBucket - preCount * step));
    const desiredEndM = Math.max(maxBucket + postCount * step, startM + (preCount + 4 + postCount) * step);
    const endM = Math.max(maxBucket, Math.min(1440 - step, desiredEndM));
    const dayMs = parseDayUtcMs(day);
    for (let m = startM; m <= endM; m += step) {
      slots.push({ day, dayMs, minutes: m });
    }
  }

  const anchorsBySlot = new Map<string, DemoPriceAnchor>();
  for (const f of allFills) {
    const bucket = Math.floor(f.minutes / step) * step;
    recordDemoAnchor(anchorsBySlot, `${f.day}|${bucket}`, f.price);
  }
  const anchorIndices: { readonly idx: number; readonly price: number }[] = [];
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i]!;
    const anchor = anchorsBySlot.get(`${s.day}|${s.minutes}`);
    if (anchor !== undefined) anchorIndices.push({ idx: i, price: anchor.closePrice });
  }

  const bars: JournalBar[] = [];
  const scale = basePx * 0.0024 * Math.sqrt(step);
  let px = snapTick(basePx + (totalNet >= 0 ? -scale * 2 : scale * 2));
  let nextAnchorPos = 0;
  for (let i = 0; i < slots.length; i += 1) {
    while (nextAnchorPos < anchorIndices.length && anchorIndices[nextAnchorPos]!.idx < i) {
      nextAnchorPos += 1;
    }
    const nextAnchor = anchorIndices[nextAnchorPos];
    const slot = slots[i]!;
    const exactAnchor = anchorsBySlot.get(`${slot.day}|${slot.minutes}`);
    const o = px;
    const drift = nextAnchor !== undefined ? (nextAnchor.price - px) / Math.max(1, nextAnchor.idx - i + 1) : 0;
    const c = exactAnchor !== undefined ? exactAnchor.closePrice : snapTick(o + drift + (r() - 0.5) * scale * 2);
    const rawH = snapTick(Math.max(o, c) + r() * scale * 0.9);
    const rawL = snapTick(Math.min(o, c) - r() * scale * 0.9);
    const h = exactAnchor !== undefined ? Math.max(rawH, exactAnchor.maxPrice) : rawH;
    const l = exactAnchor !== undefined ? Math.min(rawL, exactAnchor.minPrice) : rawL;
    bars.push({
      t: Math.floor(slot.dayMs / 1000) + slot.minutes * 60 - 9 * 3600,
      o,
      h,
      l,
      c,
      v: Math.round(120 + r() * 680 * (exactAnchor !== undefined ? 2.2 : 1)),
      day: slot.day,
      minutes: slot.minutes,
    });
    px = c;
  }
  return bars;
}
