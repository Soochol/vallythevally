import type { MarketBrief } from "../../api/generated/MarketBrief";
import type { MarketBriefBoard } from "../../api/generated/MarketBriefBoard";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefFlow } from "../../api/generated/MarketBriefFlow";
import type { MarketBriefFigure } from "../../api/generated/MarketBriefFigure";
import type { MarketBriefGauge } from "../../api/generated/MarketBriefGauge";
import type { MarketBriefMorning } from "../../api/generated/MarketBriefMorning";
import type { MarketBriefMoment } from "../../api/generated/MarketBriefMoment";
import type { MarketBriefSource } from "../../api/generated/MarketBriefSource";
import type { MarketBriefTurn } from "../../api/generated/MarketBriefTurn";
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
const NIGHT_AXIS_STEPS = 2;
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

export function sourceLabel(source: Pick<MarketBriefSource, "date" | "time" | "press">, date: string): string {
  const day = source.date === date ? "" : `${Number(source.date.slice(5, 7))}/${Number(source.date.slice(8))} `;
  return `${source.press} ${day}${source.time}`;
}

function citedIds(part: unknown): readonly string[] {
  if (typeof part !== "object" || part === null) return [];
  return Object.entries(part).flatMap(([key, value]) => (key === "sources" && Array.isArray(value) ? value : citedIds(value)));
}

export function citedCount({ summary, board, sources }: Pick<MarketBrief, "summary" | "board" | "sources">): number {
  const cited = new Set(citedIds([summary, board]));
  return sources.filter(({ id }) => cited.has(id)).length;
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

export type FlowEvent = ({ readonly kind: "told" } & MarketBriefMoment) | ({ readonly kind: "turn" } & MarketBriefTurn);

export function flowEvents({ beats, turns }: Pick<MarketBriefFlow, "beats" | "turns">): readonly FlowEvent[] {
  return [...beats.map((beat) => ({ kind: "told" as const, ...beat })), ...turns.map((turn) => ({ kind: "turn" as const, ...turn }))].sort((one, other) => one.time.localeCompare(other.time));
}

export interface SupplyPlot {
  readonly zero: number;
  readonly paths: readonly string[];
}

export function supplyPlot(supply: MarketBriefFlow["supply"], minutes: number): SupplyPlot {
  const heightOf = heights([0, ...supply.flatMap(({ path }) => path.map(([, value]) => value))]);
  return { zero: heightOf(0), paths: supply.map(({ path }) => linePath(path, minutes, heightOf)) };
}

export function flowPlot({ opened, lines }: Pick<MarketBriefFlow, "opened" | "lines">, events: readonly { readonly time: string }[]): FlowPlot {
  const points = lines.flatMap(({ path }) => path);
  const minutes = Math.max(1, ...points.map(([minute]) => minute));
  const values = points.map(([, value]) => value);
  const top = Math.max(0, ...values);
  const span = top - Math.min(0, ...values) || 1;
  const yOf = (value: number) => ((top - value) / span) * 100;
  const shareOf = (minute: number) => (minute / minutes) * 100;
  const marks: BeatMark[] = [];
  let before: { readonly minute: number; readonly lowered: boolean } | undefined;
  events.forEach(({ time }, index) => {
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

export const figureText = ({ kind, value }: MarketBriefFigure): string => (kind === "level" ? `${formatLevel(value)}%` : signedRate(value));

type Path = readonly (readonly [minute: number, value: number])[];

function linePath(path: Path, minutes: number, heightOf: (value: number) => number): string {
  return path.map(([minute, value], index) => `${index === 0 ? "M" : "L"}${((minute / minutes) * 100).toFixed(2)} ${heightOf(value).toFixed(2)}`).join("");
}

function heights(values: readonly number[]): (value: number) => number {
  const highest = Math.max(...values);
  const span = highest - Math.min(...values) || 1;
  return (value) => ((highest - value) / span) * 100;
}

export interface NightPeak {
  readonly text: string;
  readonly left: number;
  readonly top: number;
  readonly align: "start" | "center" | "end";
  readonly below: boolean;
}

export interface PlottedStep {
  readonly index: number;
  readonly number: number;
  readonly minute: number;
}

export interface StepMark {
  readonly label: string;
  readonly left: number;
  readonly top: number;
}

export interface NightPlot {
  readonly opened: number;
  readonly minutes: number;
  readonly path: Path;
  readonly line: string;
  readonly zero: number | null;
  readonly peak: NightPeak | null;
  readonly steps: readonly StepMark[];
  readonly axis: readonly string[];
  readonly under: { readonly gauge: MarketBriefGauge; readonly path: Path; readonly line: string } | null;
}

const CLOCK = /^\d{2}:\d{2}$/;
const TOUCHING_SHARE = 5;

const minuteAfter = (opened: number, time: string): number => (minuteOf(time) - opened + DAY_MINUTES) % DAY_MINUTES;

export function plottedSteps({ gauges, story }: Pick<MarketBriefMorning, "gauges" | "story">): readonly PlottedStep[] {
  const chart = gauges[0]?.chart ?? null;
  const last = chart?.path.at(-1)?.[0];
  if (chart === null || last === undefined) return [];
  return story
    .flatMap(({ when }, index) => (CLOCK.test(when) ? { index, minute: minuteAfter(chart.opened, when) } : []))
    .filter(({ minute }) => minute <= last)
    .map((step, place) => ({ ...step, number: place + 1 }));
}

function stepMarks(steps: readonly PlottedStep[], placeOf: (minute: number) => Omit<StepMark, "label">): readonly StepMark[] {
  return [...steps].sort((one, other) => one.minute - other.minute).reduce<readonly StepMark[]>((marks, { number, minute }) => {
    const place = placeOf(minute);
    const before = marks.at(-1);
    return before !== undefined && place.left - before.left < TOUCHING_SHARE
      ? [...marks.slice(0, -1), { ...before, label: `${before.label}·${number}` }]
      : [...marks, { ...place, label: String(number) }];
  }, []);
}

const alignAt = (left: number): NightPeak["align"] => (left < 20 ? "start" : left > 75 ? "end" : "center");

const farthest = (path: Path): number => path.reduce((best, point) => (Math.abs(point[1]) > Math.abs(best[1]) ? point : best))[0];

export function nightPlot(gauge: MarketBriefGauge, gauges: readonly MarketBriefGauge[], steps: readonly PlottedStep[]): NightPlot | null {
  const { chart, unit } = gauge;
  if (chart === null || chart.path.length === 0) return null;
  const { opened, path } = chart;
  const isYield = unit === "yield";
  const rate = isYield ? undefined : gauges.find((other) => other.unit === "yield" && other.chart?.opened === opened);
  const under = rate?.chart?.path ?? [];
  const minutes = Math.max(1, ...[...path, ...under].map(([minute]) => minute));
  const values = path.map(([, value]) => value);
  const heightOf = heights(isYield ? values : [0, ...values]);
  const placeOf = (minute: number) => ({ left: (minute / minutes) * 100, top: heightOf(valueNear(path, minute) ?? 0) });
  const peak = (): NightPeak => {
    const minute = farthest(path);
    const place = placeOf(minute);
    return { ...place, text: `${clockText(opened, minute)} ${signedRate(valueNear(path, minute) ?? 0)}`, align: alignAt(place.left), below: place.top > 50 };
  };
  return {
    opened,
    minutes,
    path,
    line: linePath(path, minutes, heightOf),
    zero: isYield ? null : heightOf(0),
    peak: isYield ? null : peak(),
    steps: opened === gauges[0]?.chart?.opened ? stepMarks(steps, placeOf) : [],
    axis: Array.from({ length: NIGHT_AXIS_STEPS + 1 }, (_, step) => clockText(opened, Math.round((minutes / NIGHT_AXIS_STEPS) * step))),
    under: rate === undefined || under.length === 0 ? null : { gauge: rate, path: under, line: linePath(under, minutes, heights(under.map(([, value]) => value))) },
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
