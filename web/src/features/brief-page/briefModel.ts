import type { MarketBrief } from "../../api/generated/MarketBrief";
import type { MarketBriefBoard } from "../../api/generated/MarketBriefBoard";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefFlow } from "../../api/generated/MarketBriefFlow";
import type { MarketBriefGauge } from "../../api/generated/MarketBriefGauge";
import type { MarketBriefSource } from "../../api/generated/MarketBriefSource";
import { MINUS } from "../../lib/format";
import { formatLevel, signedRate } from "../market-page/marketFormat";

export type BriefSlot = MarketBriefBoard["slot"];

export const BRIEF_SLOTS = [
  { slot: "06", time: "07:00", name: "장전" },
  { slot: "16", time: "16:00", name: "정규장 마감" },
  { slot: "20", time: "20:00", name: "하루 마감" },
] as const satisfies readonly { readonly slot: BriefSlot; readonly time: string; readonly name: string }[];

const DAY_MINUTES = 1440;
const AXIS_STEPS = 3;
const TIGHT_MINUTES = 24;

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const weekday = (date: string): number => new Date(dayMs(date)).getUTCDay();

export const dateParam = (value: string | null): string | null => (value !== null && DATE.test(value) ? value : null);

export const dayTitle = (date: string): string => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${WEEKDAYS[weekday(date)]}요일`;

export const shortDay = (date: string): string => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${WEEKDAYS[weekday(date)]}`;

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

export interface ScheduleDay {
  readonly day: string;
  readonly events: readonly MarketBriefEvent[];
}

export function scheduleDays(events: readonly MarketBriefEvent[]): readonly ScheduleDay[] {
  return [...new Set(events.map((event) => event.day))].map((day) => ({ day, events: events.filter((event) => event.day === day) }));
}

const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function clockText(opened: number, minute: number): string {
  const clock = (opened + minute) % DAY_MINUTES;
  return `${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}`;
}

export interface BeatMark {
  readonly number: number;
  readonly share: number;
  readonly lowered: boolean;
}

export interface FlowPlot {
  readonly minutes: number;
  readonly zero: number;
  readonly paths: readonly string[];
  readonly marks: readonly BeatMark[];
  readonly axis: readonly string[];
}

export function flowPlot({ opened, lines, beats }: MarketBriefFlow): FlowPlot {
  const points = lines.flatMap(({ path }) => path);
  const minutes = Math.max(1, ...points.map(([minute]) => minute));
  const values = points.map(([, value]) => value);
  const top = Math.max(0, ...values);
  const span = top - Math.min(0, ...values) || 1;
  const yOf = (value: number) => ((top - value) / span) * 100;
  const shareOf = (minute: number) => (minute / minutes) * 100;
  const marks: BeatMark[] = [];
  let before: { readonly minute: number; readonly lowered: boolean } | undefined;
  beats.forEach(({ time }, index) => {
    const minute = (minuteOf(time) - opened + DAY_MINUTES) % DAY_MINUTES;
    if (minute > minutes) return;
    const lowered = before !== undefined && !before.lowered && minute - before.minute < TIGHT_MINUTES;
    marks.push({ number: index + 1, share: shareOf(minute), lowered });
    before = { minute, lowered };
  });
  return {
    minutes,
    zero: yOf(0),
    paths: lines.map(({ path }) => path.map(([minute, value], index) => `${index === 0 ? "M" : "L"}${shareOf(minute).toFixed(2)} ${yOf(value).toFixed(2)}`).join("")),
    marks,
    axis: Array.from({ length: AXIS_STEPS + 1 }, (_, step) => clockText(opened, Math.round((minutes / AXIS_STEPS) * step))),
  };
}

export function valueNear(path: readonly (readonly [minute: number, value: number])[], minute: number): number | null {
  const near = path.reduce<readonly [number, number] | null>((best, point) => (best === null || Math.abs(point[0] - minute) < Math.abs(best[0] - minute) ? point : best), null);
  return near?.[1] ?? null;
}

export const streakText = (days: number): string => `${Math.abs(days)}일째`;

export const wonText = (eok: number): string => {
  const whole = Math.round(Math.abs(eok));
  const [jo, rest] = [Math.floor(whole / 10_000), whole % 10_000];
  const amount = [jo > 0 ? `${jo.toLocaleString("ko-KR")}조` : "", rest > 0 || jo === 0 ? `${rest.toLocaleString("ko-KR")}억` : ""].filter(Boolean).join(" ");
  return `${whole === 0 ? "" : eok > 0 ? "+" : MINUS}${amount}원`;
};
