import type { KstDate } from "../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../api/generated/MarketCalendarEvent";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { addKstDays, kstDayStart } from "../../lib/kst";
import { formatKstDate, parseKstDate, shiftCalendarMonths } from "../../lib/kstDate";
import { type CalendarFilter, isPast, nextWeekday, REGION_LABEL, weekdayColumn } from "../market-page/calendar/calendarModel";

export const WEEKDAYS = ["월", "화", "수", "목", "금"] as const;
const LARGE_COMPANY_MILLION_WON = 2_000_000_000;
const ROOM_PER_DROP = 8;
const FEWEST_DROPS = 4;
const DROP_LIFT = 4;
const HOUR = 3_600;
const IMPORTANCE_ORDER = { high: 0, normal: 1, low: 2 } as const;

export interface CalendarChoice {
  readonly kind: CalendarFilter;
  readonly importantOnly: boolean;
}

const partsOf = (day: KstDate) => parseKstDate(day)!;

export const monthStart = (day: KstDate): KstDate => formatKstDate(partsOf(day).year, partsOf(day).month, 1);
export const mondayOf = (day: KstDate): KstDate => addKstDays(day, 1 - (partsOf(day).dow || 7));
export const weekDays = (monday: KstDate): KstDate[] => WEEKDAYS.map((_, index) => addKstDays(monday, index));
export const yearOf = (day: KstDate): number => partsOf(day).year;
export const monthNumber = (day: KstDate): number => partsOf(day).month;
export const dateLabel = (day: KstDate): string => `${partsOf(day).month}월 ${partsOf(day).day}일`;

export function monthGrid(month: KstDate): KstDate[] {
  const last = addKstDays(shiftCalendarMonths(month, 1), -1);
  const days: KstDate[] = [];
  for (let monday = mondayOf(nextWeekday(month)); monday <= last; monday = addKstDays(monday, 7)) days.push(...weekDays(monday));
  return days;
}

export const isChosen = (event: MarketCalendarEvent, { kind, importantOnly }: CalendarChoice): boolean =>
  (kind === "all" || event.kind === kind) && (!importantOnly || event.importance === "high");

export function eventTitle(event: MarketCalendarEvent): string {
  const namesItself = event.region === "korea" || /^(FOMC|ECB)/.test(event.name) || event.name.startsWith(REGION_LABEL[event.region]);
  return namesItself ? event.name : `${REGION_LABEL[event.region]} ${event.name}`;
}

const secondOfDay = (at: UnixSeconds): number => at - kstDayStart(at);

const timeOrder = ({ timing }: MarketCalendarEvent): number =>
  timing.kind === "at" ? secondOfDay(timing.at) : timing.kind === "undecided" ? Number.POSITIVE_INFINITY : -1;

const byWeight = (a: MarketCalendarEvent, b: MarketCalendarEvent): number =>
  IMPORTANCE_ORDER[a.importance] - IMPORTANCE_ORDER[b.importance] || (b.marketCapMillionWon ?? -1) - (a.marketCapMillionWon ?? -1);

const compare = (a: number | string, b: number | string): number => (a < b ? -1 : a > b ? 1 : 0);

const byTime = (a: MarketCalendarEvent, b: MarketCalendarEvent): number => compare(a.day, b.day) || compare(timeOrder(a), timeOrder(b)) || byWeight(a, b);

export const eventsOn = (events: readonly MarketCalendarEvent[], day: KstDate): MarketCalendarEvent[] =>
  events
    .filter((event) => (event.timing.kind === "through" ? event.day <= day && event.timing.lastDay >= day : weekdayColumn(event.day) === day))
    .sort((a, b) => compare(timeOrder(a), timeOrder(b)) || byWeight(a, b));

const CLOSED = "휴장";

const isKoreanClosure = (event: MarketCalendarEvent): boolean => event.region === "korea" && event.kind === "closure" && event.name.startsWith(CLOSED);

export function holidayOn(events: readonly MarketCalendarEvent[], day: KstDate): string | null {
  const closure = events.find((event) => event.day === day && isKoreanClosure(event));
  if (closure === undefined) return null;
  const reason = /\((.*)\)/.exec(closure.name)?.[1];
  return reason === undefined ? CLOSED : `${CLOSED} · ${reason}`;
}

export const cellNames = (events: readonly MarketCalendarEvent[]): MarketCalendarEvent[] =>
  events.filter((event) => !isKoreanClosure(event)).sort(byWeight).slice(0, 2);

export type DropSize = "large" | "medium" | "small";

export const dropSize = (event: MarketCalendarEvent): DropSize =>
  event.importance === "high" || (event.marketCapMillionWon ?? 0) > LARGE_COMPANY_MILLION_WON ? "large" : event.importance === "normal" ? "medium" : "small";

const DROP_RADIUS: Readonly<Record<DropSize, number>> = { large: 15, medium: 10, small: 6 };
const DROP_REACH = 0.84;

export interface Drop {
  readonly event: MarketCalendarEvent;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export function layDrops(events: readonly MarketCalendarEvent[], choice: CalendarChoice, width: number): Drop[] {
  const kept = new Set([...events].sort(byWeight).slice(0, Math.max(FEWEST_DROPS, Math.floor(width / ROOM_PER_DROP))));
  const drops = events.filter((event) => kept.has(event));
  const reachOf = (event: MarketCalendarEvent) => (isChosen(event, choice) ? DROP_RADIUS[dropSize(event)] * DROP_REACH : 0);
  const total = drops.reduce((sum, event) => sum + reachOf(event) * 2, 0);
  const scale = total === 0 ? 1 : Math.min(1, width / total);
  let x = 0;
  let shown = 0;
  return drops.map((event) => {
    const reach = reachOf(event) * scale;
    const at = x + reach;
    x += reach * 2;
    if (reach === 0) return { event, x: at, y: 0, radius: 0 };
    shown += 1;
    return { event, x: at, y: shown % 2 === 0 ? -DROP_LIFT : DROP_LIFT, radius: reach / DROP_REACH };
  });
}

export interface DayGroup {
  readonly name: string;
  readonly events: readonly MarketCalendarEvent[];
}

const PRE_OPEN = 6 * HOUR;
const OPEN = 9 * HOUR;
const CLOSE = 15.5 * HOUR;
const EVENING = 20 * HOUR;

function groupName(event: MarketCalendarEvent, day: KstDate, closed: boolean): string {
  const { timing } = event;
  if (timing.kind === "through") return "청약";
  if (timing.kind === "all_day") return "종일";
  if (timing.kind === "undecided") return "시각 미정";
  if (event.day !== day) return "주말";
  const second = secondOfDay(timing.at);
  if (second < PRE_OPEN) return "새벽";
  if (closed) return "하루";
  if (second < OPEN) return "장 시작 전";
  if (second < CLOSE) return "장중";
  return second < EVENING ? "장 마감 뒤" : "밤";
}

export function dayGroups(events: readonly MarketCalendarEvent[], day: KstDate, closed: boolean): DayGroup[] {
  const groups = new Map<string, MarketCalendarEvent[]>();
  for (const event of events) {
    const name = groupName(event, day, closed);
    groups.set(name, [...(groups.get(name) ?? []), event]);
  }
  return [...groups].map(([name, grouped]) => ({ name, events: grouped }));
}

export const WEEK_SLOTS = [
  { id: "before", name: "장 시작 전", hours: "06~09시" },
  { id: "session", name: "장중", hours: "09:00~15:30" },
  { id: "after", name: "장 마감 뒤", hours: "~20시" },
  { id: "night", name: "밤사이", hours: "다음 날 06시까지" },
] as const;

export type WeekSlotId = (typeof WEEK_SLOTS)[number]["id"];

export interface WeekSpan {
  readonly event: MarketCalendarEvent;
  readonly from: number;
  readonly to: number;
  readonly lane: number;
}

export interface WeekTable {
  readonly spans: readonly WeekSpan[];
  readonly lanes: number;
  readonly untimed: readonly (readonly MarketCalendarEvent[])[];
  readonly slots: Readonly<Record<WeekSlotId, readonly (readonly MarketCalendarEvent[])[]>>;
}

function weekPlace(event: MarketCalendarEvent, at: UnixSeconds): { readonly day: KstDate; readonly slot: WeekSlotId } {
  const second = secondOfDay(at);
  const saturdayClose = partsOf(event.day).dow === 6 && second === PRE_OPEN;
  if (second < PRE_OPEN || saturdayClose) return { day: weekdayColumn(addKstDays(event.day, -1)), slot: "night" };
  const slot = second < OPEN ? "before" : second < CLOSE ? "session" : second < EVENING ? "after" : "night";
  return { day: weekdayColumn(event.day), slot };
}

export function weekTable(events: readonly MarketCalendarEvent[], days: readonly KstDate[]): WeekTable {
  const columns = (): MarketCalendarEvent[][] => days.map(() => []);
  const untimed = columns();
  const slots: Record<WeekSlotId, MarketCalendarEvent[][]> = { before: columns(), session: columns(), after: columns(), night: columns() };
  const spans: WeekSpan[] = [];
  for (const event of [...events].sort(byTime)) {
    const { timing } = event;
    if (timing.kind === "through") {
      const from = days.findIndex((day) => day >= event.day);
      const to = days.findLastIndex((day) => day <= timing.lastDay);
      if (from < 0 || to < from) continue;
      const overlapping = new Set(spans.filter((span) => from <= span.to && to >= span.from).map((span) => span.lane));
      let lane = 0;
      while (overlapping.has(lane)) lane += 1;
      spans.push({ event, from, to, lane });
    } else if (timing.kind === "at") {
      const { day, slot } = weekPlace(event, timing.at);
      slots[slot][days.indexOf(day)]?.push(event);
    } else untimed[days.indexOf(weekdayColumn(event.day))]?.push(event);
  }
  return { spans, lanes: Math.max(0, ...spans.map((span) => span.lane + 1)), untimed, slots };
}

export function nextImportant(events: readonly MarketCalendarEvent[], now: UnixSeconds): MarketCalendarEvent | null {
  const upcoming = events.filter((event) => event.timing.kind !== "through" && event.timing.kind !== "all_day" && !isPast(event, now)).sort(byTime);
  return upcoming.find((event) => event.importance === "high") ?? upcoming[0] ?? null;
}

export function firstDayOfMonth(events: readonly MarketCalendarEvent[], month: KstDate, today: KstDate): KstDate {
  const days = monthGrid(month).filter((day) => monthStart(day) === month);
  const ahead = days.filter((day) => day >= today);
  return ahead.find((day) => eventsOn(events, day).some((event) => event.importance === "high")) ?? ahead[0] ?? days.at(-1)!;
}

export interface CalendarRange {
  readonly first: KstDate;
  readonly last: KstDate;
}

export function calendarRange(events: readonly MarketCalendarEvent[], today: KstDate): CalendarRange {
  const days = [today, ...events.map((event) => weekdayColumn(event.day))].sort();
  return { first: days[0]!, last: days.at(-1)! };
}

export function dayDistance(day: KstDate, today: KstDate): string {
  const days = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  if (days === 0) return "오늘";
  if (days === 1) return "내일";
  if (days === -1) return "어제";
  return days > 0 ? `${days}일 뒤` : `${-days}일 전`;
}
