import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { NewsItem } from "../../api/generated/NewsItem";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDateOf } from "../../chart/barJump";
import { parseKstDate } from "../../lib/kstDate";
import type { DayPoint } from "../watch/dayLine";

export interface NewsDateGroup {
  readonly date: KstDate;
  readonly items: readonly NewsItem[];
}

export const DAY_START_MINUTE = 480;
export const DAY_END_MINUTE = 1_200;

export type ReturnTone = "up" | "down" | "flat";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
const SECONDS_PER_DAY = 86_400;
const KST_OFFSET_SECONDS = 32_400;

function compareDesc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

export function mergeNewsItems(primary: readonly NewsItem[], secondary: readonly NewsItem[]): NewsItem[] {
  const seen = new Set<string>();
  const merged: NewsItem[] = [];
  for (const source of [primary, secondary]) {
    for (const item of source) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  merged.sort((a, b) => compareDesc(a.date, b.date) || compareDesc(a.time, b.time) || compareDesc(a.seq, b.seq));
  return merged;
}

export function groupNewsByDate(
  items: readonly NewsItem[],
  pinnedDate: KstDate | null,
  hasQuery: boolean,
): NewsDateGroup[] {
  const byDate = new Map<KstDate, NewsItem[]>();
  for (const item of items) {
    const bucket = byDate.get(item.date);
    if (bucket) bucket.push(item);
    else byDate.set(item.date, [item]);
  }
  const dates = [...byDate.keys()].sort(compareDesc);
  const groups: NewsDateGroup[] = dates.map((date) => ({ date, items: byDate.get(date)! }));
  if (pinnedDate !== null && !hasQuery && !byDate.has(pinnedDate)) {
    groups.unshift({ date: pinnedDate, items: [] });
  }
  return groups;
}

export function filterNewsByTitle(items: readonly NewsItem[], query: string): NewsItem[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...items];
  return items.filter((item) => item.title.toLowerCase().includes(needle));
}

export function computeDailyReturns(bars: readonly Bar[]): ReadonlyMap<KstDate, number> {
  const sorted = [...bars].sort((a, b) => a.t - b.t);
  const returns = new Map<KstDate, number>();
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    if (prev.c <= 0) continue;
    returns.set(kstDateOf(curr.t), ((curr.c - prev.c) / prev.c) * 100);
  }
  return returns;
}

export function previousCloses(bars: readonly Bar[]): ReadonlyMap<KstDate, number> {
  const sorted = [...bars].sort((a, b) => a.t - b.t);
  return new Map(sorted.slice(1).flatMap((bar, index) => (sorted[index]!.c > 0 ? [[kstDateOf(bar.t), sorted[index]!.c] as const] : [])));
}

const minuteShare = (minute: number): number =>
  Math.max(0, Math.min(1, (minute - DAY_START_MINUTE) / (DAY_END_MINUTE - DAY_START_MINUTE)));

export function timeShare(time: string): number {
  const [hour, minute] = formatNewsTime(time).split(":").map(Number);
  return minuteShare((hour ?? 0) * 60 + (minute ?? 0));
}

export function dayPointsOf(bars: readonly Bar[], previousClose: number): DayPoint[] {
  return bars.flatMap((bar) => {
    const minute = Math.floor(((bar.t + KST_OFFSET_SECONDS) % SECONDS_PER_DAY) / 60);
    if (minute < DAY_START_MINUTE || minute > DAY_END_MINUTE) return [];
    return [{ x: minuteShare(minute), rate: (bar.c / previousClose - 1) * 100 }];
  });
}

export function formatNewsShortDate(date: KstDate): string {
  const parts = parseKstDate(date);
  if (!parts) return date;
  return `${String(parts.month).padStart(2, "0")}/${String(parts.day).padStart(2, "0")}`;
}

export function formatNewsDateLabel(date: KstDate): string {
  const parts = parseKstDate(date);
  if (!parts) return date;
  return `${formatNewsShortDate(date)} (${WEEKDAYS[parts.dow]})`;
}

export function formatNewsTime(time: string): string {
  if (/^\d{2}:\d{2}/.test(time)) return time.slice(0, 5);
  if (/^\d{6}$/.test(time)) return `${time.slice(0, 2)}:${time.slice(2, 4)}`;
  return time;
}

export function formatReturnRate(rate: number): string {
  const formatted = Math.abs(rate).toFixed(2);
  if (formatted === "0.00") return "0.00%";
  return `${rate > 0 ? "+" : "−"}${formatted}%`;
}

export function returnTone(rate: number): ReturnTone {
  if (Math.abs(rate).toFixed(2) === "0.00") return "flat";
  return rate > 0 ? "up" : "down";
}

export function isWeekendKstDate(date: KstDate): boolean {
  const parts = parseKstDate(date);
  return parts !== null && (parts.dow === 0 || parts.dow === 6);
}

export function nextDayUnixSec(date: KstDate): UnixSeconds {
  return Math.floor(Date.parse(`${date}T00:00:00+09:00`) / 1000) + SECONDS_PER_DAY;
}

export function daySpanBetween(older: KstDate, newer: KstDate): number {
  const a = parseKstDate(older);
  const b = parseKstDate(newer);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.max(0, Math.round((msB - msA) / (SECONDS_PER_DAY * 1000)));
}
