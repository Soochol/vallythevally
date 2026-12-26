import type { KstDate } from "../../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../../api/generated/MarketCalendarEvent";
import type { MarketCalendarKind } from "../../../api/generated/MarketCalendarKind";
import type { MarketCalendarRegion } from "../../../api/generated/MarketCalendarRegion";
import type { UnixSeconds } from "../../../api/generated/UnixSeconds";
import { subject } from "../../../lib/josa";
import { addKstDays, DAY_SECONDS, kstDayStart, kstDayStartOfIsoDate, kstIsoDate } from "../../../lib/kst";
import { parseKstDate } from "../../../lib/kstDate";

export type CalendarFilter = "all" | MarketCalendarKind;

export const CALENDAR_FILTERS: readonly { value: CalendarFilter; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "rate", label: "금리" },
  { value: "indicator", label: "경제지표" },
  { value: "offering", label: "공모·상장" },
  { value: "closure", label: "휴장·만기" },
  { value: "earnings", label: "실적" },
];

export const REGION_LABEL: Readonly<Record<MarketCalendarRegion, string>> = { korea: "국내", us: "미국", europe: "유럽", japan: "일본", china: "중국" };

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
const FIVE_DAYS = 5;
const MONTH_WEEKS = 5;

const weekdayOf = (day: KstDate): number => parseKstDate(day)?.dow ?? 0;
const dayOfMonth = (day: KstDate): number => parseKstDate(day)?.day ?? 0;
const monthOf = (day: KstDate): number => parseKstDate(day)?.month ?? 0;

export const weekdayLabel = (day: KstDate): string => WEEKDAYS[weekdayOf(day)]!;
export const dayNumber = dayOfMonth;

export function weekdayColumn(day: KstDate): KstDate {
  const dow = weekdayOf(day);
  if (dow === 6) return addKstDays(day, -1);
  if (dow === 0) return addKstDays(day, -2);
  return day;
}

function nextWeekday(day: KstDate): KstDate {
  const dow = weekdayOf(day);
  if (dow === 6) return addKstDays(day, 2);
  if (dow === 0) return addKstDays(day, 1);
  return day;
}

export function fiveDays(today: KstDate): KstDate[] {
  const days = [nextWeekday(today)];
  while (days.length < FIVE_DAYS) days.push(nextWeekday(addKstDays(days.at(-1)!, 1)));
  return days;
}

export function monthDays(today: KstDate): KstDate[] {
  const start = nextWeekday(today);
  const monday = addKstDays(start, 1 - weekdayOf(start));
  return Array.from({ length: MONTH_WEEKS * FIVE_DAYS }, (_, index) => addKstDays(monday, Math.floor(index / FIVE_DAYS) * 7 + (index % FIVE_DAYS)));
}

export const monthCellLabel = (day: KstDate, previous: KstDate | undefined): string =>
  previous === undefined || monthOf(previous) !== monthOf(day) ? `${monthOf(day)}월 ${dayOfMonth(day)}일` : String(dayOfMonth(day));

export const eventKey = (event: MarketCalendarEvent): string => `${event.day}-${event.region}-${event.name}`;

function columnOf(event: MarketCalendarEvent, firstDay: KstDate): KstDate {
  const column = weekdayColumn(event.day);
  return event.timing.kind === "through" && column < firstDay && event.timing.lastDay >= firstDay ? firstDay : column;
}

export function eventsByDay(events: readonly MarketCalendarEvent[], days: readonly KstDate[], filter: CalendarFilter): ReadonlyMap<KstDate, MarketCalendarEvent[]> {
  const byDay = new Map<KstDate, MarketCalendarEvent[]>(days.map((day) => [day, []]));
  for (const event of events) if (filter === "all" || event.kind === filter) byDay.get(columnOf(event, days[0]!))?.push(event);
  return byDay;
}

export interface DayListing {
  readonly shown: readonly MarketCalendarEvent[];
  readonly over: number;
}

const byMarketCap = (a: MarketCalendarEvent, b: MarketCalendarEvent): number => (b.marketCapMillionWon ?? -1) - (a.marketCapMillionWon ?? -1);

export function dayListing(events: readonly MarketCalendarEvent[], limit: number, expanded: boolean, pinned: MarketCalendarEvent | null): DayListing {
  const others = events.filter((event) => event.kind !== "earnings");
  const earnings = events.filter((event) => event.kind === "earnings").sort(byMarketCap);
  const top = earnings.slice(0, limit);
  if (pinned !== null && earnings.indexOf(pinned) >= limit) top[limit - 1] = pinned;
  return { shown: [...others, ...(expanded ? earnings : top)], over: earnings.length - top.length };
}

const UNDECIDED_SETTLED_SECONDS = DAY_SECONDS / 2;

export function isPast(event: MarketCalendarEvent, now: UnixSeconds): boolean {
  if (event.timing.kind === "at") return event.timing.at <= now;
  if (event.timing.kind === "undecided") return kstDayStartOfIsoDate(event.day) + (event.kind === "earnings" ? DAY_SECONDS : UNDECIDED_SETTLED_SECONDS) <= now;
  const lastDay = event.timing.kind === "through" ? event.timing.lastDay : event.day;
  return lastDay < kstIsoDate(now);
}

const clockOf = (at: UnixSeconds): string => {
  const minutes = Math.floor((at - kstDayStart(at)) / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};

export function timingLabel(event: MarketCalendarEvent, column: KstDate): string {
  if (event.timing.kind === "through") return `~${dayOfMonth(event.timing.lastDay)}일`;
  const time = event.timing.kind === "at" ? clockOf(event.timing.at) : event.timing.kind === "all_day" ? "종일" : "시각 미정";
  return event.day === column ? time : `${dayOfMonth(event.day)}일 ${time}`;
}

const IMPORTANCE_RANK = { low: 1, normal: 2, high: 3 } as const;

export function nextEvent(events: readonly MarketCalendarEvent[], days: readonly KstDate[], now: UnixSeconds): MarketCalendarEvent | null {
  const upcoming = events.filter((event) => event.timing.kind !== "through" && event.timing.kind !== "all_day" && days.includes(weekdayColumn(event.day)) && !isPast(event, now));
  let next: MarketCalendarEvent | null = null;
  for (const event of upcoming) if (next === null || IMPORTANCE_RANK[event.importance] > IMPORTANCE_RANK[next.importance]) next = event;
  return next;
}

export function untilLabel(event: MarketCalendarEvent, now: UnixSeconds): string | null {
  if (event.timing.kind !== "at") {
    const days = Math.round((kstDayStartOfIsoDate(event.day) - kstDayStart(now)) / DAY_SECONDS);
    return days <= 0 ? null : `${days}일 뒤`;
  }
  const minutes = Math.ceil((event.timing.at - now) / 60);
  if (minutes <= 0) return null;
  if (minutes < 60) return `${minutes}분 뒤`;
  if (minutes < 24 * 60) {
    const rest = minutes % 60;
    return `${Math.floor(minutes / 60)}시간${rest === 0 ? "" : ` ${rest}분`} 뒤`;
  }
  return `${Math.round((kstDayStartOfIsoDate(event.day) - kstDayStart(now)) / DAY_SECONDS)}일 뒤`;
}

function spokenClock(at: UnixSeconds): string {
  const minutes = Math.floor((at - kstDayStart(at)) / 60);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const part = hour < 6 ? "새벽" : hour < 12 ? "오전" : hour < 18 ? "오후" : hour < 21 ? "저녁" : "밤";
  return `${part} ${hour > 12 ? hour - 12 : hour === 0 ? 12 : hour}시${minute === 0 ? "" : ` ${minute}분`}`;
}

const LISTING_SUFFIX = " 신규상장";

function happens(event: MarketCalendarEvent): string {
  const region = event.region === "korea" || event.name.startsWith("FOMC") || event.name.startsWith("ECB") ? "" : `${REGION_LABEL[event.region]} `;
  if (event.name.endsWith(LISTING_SUFFIX)) return `${subject(event.name.slice(0, -LISTING_SUFFIX.length))} 상장합니다`;
  if (event.kind === "rate") return `${region}${event.name.endsWith("결정") ? "기준금리가" : subject(event.name)} 정해집니다`;
  return event.kind === "closure" ? `${region}${event.name}입니다` : `${region}${subject(event.name)} 나옵니다`;
}

export function headlineOf(event: MarketCalendarEvent, now: UnixSeconds): string {
  const today = kstIsoDate(now);
  const day = event.day === today ? "오늘" : event.day === addKstDays(today, 1) ? "내일" : `${monthOf(event.day)}월 ${dayOfMonth(event.day)}일`;
  const time = event.timing.kind === "at" ? ` ${spokenClock(event.timing.at)}에` : "";
  return `${day}${time} ${happens(event)}`;
}

export function detailDate(event: MarketCalendarEvent): string {
  const day = (date: KstDate) => `${monthOf(date)}월 ${dayOfMonth(date)}일 (${weekdayLabel(date)})`;
  if (event.timing.kind === "through") return event.timing.lastDay === event.day ? day(event.day) : `${day(event.day)} ~ ${day(event.timing.lastDay)}`;
  return `${day(event.day)} ${timingLabel(event, event.day)}`;
}
