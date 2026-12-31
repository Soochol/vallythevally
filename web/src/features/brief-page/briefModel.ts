import type { MarketBrief } from "../../api/generated/MarketBrief";
import type { MarketBriefBoard } from "../../api/generated/MarketBriefBoard";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefGauge } from "../../api/generated/MarketBriefGauge";
import type { MarketBriefReason } from "../../api/generated/MarketBriefReason";
import type { MarketBriefSource } from "../../api/generated/MarketBriefSource";
import { MINUS } from "../../lib/format";
import { formatLevel, signedRate } from "../market-page/marketFormat";

export type BriefSlot = MarketBriefBoard["slot"];

export const BRIEF_SLOTS = [
  { slot: "06", time: "06:00", name: "장전", question: "간밤에 무슨 일이 있었고, 어떤 국내 종목과 이어지나" },
  { slot: "16", time: "16:00", name: "정규장 마감", question: "오늘 무슨 일이 있었고, 왜 그랬나" },
  { slot: "20", time: "20:00", name: "하루 마감", question: "마감 뒤 무엇이 달라졌고, 다음 장에 무엇이 남나" },
] as const satisfies readonly { readonly slot: BriefSlot; readonly time: string; readonly name: string; readonly question: string }[];

export const OPENING_MINUTE = 540;
export const CLOSING_MINUTE = 930;
const TIGHT_MINUTES = 24;

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
const DAY_MS = 86_400_000;
const DAYS_IN_WEEK = 7;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const weekday = (date: string): number => new Date(dayMs(date)).getUTCDay();

export const dateParam = (value: string | null): string | null => (value !== null && DATE.test(value) ? value : null);

export const dayTitle = (date: string): string => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${WEEKDAYS[weekday(date)]}요일`;

export const shortDay = (date: string): string => `${Number(date.slice(8))} ${WEEKDAYS[weekday(date)]}`;

export function shownBrief(briefs: readonly MarketBrief[], slot: string | null): MarketBrief | undefined {
  return briefs.find((brief) => brief.board.slot === slot) ?? briefs.at(-1);
}

export function sourceLabel(source: MarketBriefSource, date: string): string {
  const day = source.date === date ? "" : `${Number(source.date.slice(5, 7))}/${Number(source.date.slice(8))} `;
  return `${source.press} ${day}${source.time}`;
}

export function gaugeText({ unit, value, change }: MarketBriefGauge): { readonly value: string; readonly change: string } {
  switch (unit) {
    case "index":
      return { value: formatLevel(value), change: signedRate(change) };
    case "yield":
      return { value: `${formatLevel(value)}%`, change: `${signedRate(change)}p` };
    case "won":
      return { value: `${formatLevel(value)}원`, change: signedRate(change) };
    case "dollar":
      return { value: `$${formatLevel(value)}`, change: signedRate(change) };
  }
}

export const shadeOf = (percent: number): number => Math.min(70, Math.round(8 + Math.abs(percent) * 11));

export function movedText({ rising, falling, total }: MarketBriefReason): string {
  if (rising === total) return `${total}종목 모두 오름`;
  if (falling === total) return `${total}종목 모두 내림`;
  return `${total}종목 중 ${rising} 오름`;
}

export interface ScheduleDay {
  readonly day: string;
  readonly events: readonly MarketBriefEvent[];
}

export function scheduleWeeks(events: readonly MarketBriefEvent[], date: string): readonly { readonly name: string; readonly days: readonly ScheduleDay[] }[] {
  const nextMonday = dayMs(date) + (DAYS_IN_WEEK - ((weekday(date) + 6) % DAYS_IN_WEEK)) * DAY_MS;
  const days = [...new Set(events.map((event) => event.day))].map((day) => ({ day, events: events.filter((event) => event.day === day) }));
  return [
    { name: "이번 주", days: days.filter(({ day }) => dayMs(day) < nextMonday) },
    { name: "다음 주", days: days.filter(({ day }) => dayMs(day) >= nextMonday) },
  ].filter((week) => week.days.length > 0);
}

export interface PlotLine {
  readonly points: readonly (readonly [minute: number, value: number])[];
}

export function plotPaths(lines: readonly PlotLine[]): { readonly zero: number; readonly paths: readonly string[] } {
  const values = lines.flatMap(({ points }) => points.map(([, value]) => value));
  const top = Math.max(0, ...values);
  const span = top - Math.min(0, ...values) || 1;
  const yOf = (value: number) => ((top - value) / span) * 100;
  const pathOf = ({ points }: PlotLine) => points.map(([minute, value], index) => `${index === 0 ? "M" : "L"}${minuteShare(minute).toFixed(2)} ${yOf(value).toFixed(2)}`).join("");
  return { zero: yOf(0), paths: lines.map(pathOf) };
}

export const minuteShare = (minute: number): number => ((minute - OPENING_MINUTE) / (CLOSING_MINUTE - OPENING_MINUTE)) * 100;

export const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export interface EventMark {
  readonly number: number;
  readonly time: string;
  readonly lowered: boolean;
}

export function eventMarks(times: readonly string[]): readonly EventMark[] {
  const marks: EventMark[] = [];
  times.forEach((time, index) => {
    const minute = minuteOf(time);
    if (minute < OPENING_MINUTE || minute > CLOSING_MINUTE) return;
    const before = marks.at(-1);
    marks.push({ number: index + 1, time, lowered: before !== undefined && !before.lowered && minute - minuteOf(before.time) < TIGHT_MINUTES });
  });
  return marks;
}

export const streakText = (days: number): string => `${Math.abs(days)}일째`;

export const wonText = (eok: number): string => {
  const whole = Math.round(Math.abs(eok));
  const [jo, rest] = [Math.floor(whole / 10_000), whole % 10_000];
  const amount = [jo > 0 ? `${jo.toLocaleString("ko-KR")}조` : "", rest > 0 || jo === 0 ? `${rest.toLocaleString("ko-KR")}억` : ""].filter(Boolean).join(" ");
  return `${whole === 0 ? "" : eok > 0 ? "+" : MINUS}${amount}원`;
};
