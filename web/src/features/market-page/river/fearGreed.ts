import type { MarketFearGreedDay } from "../../../api/generated/MarketFearGreedDay";
import type { MarketFearGreedReadings } from "../../../api/generated/MarketFearGreedReadings";

const NEUTRAL = 50;
const FULL_COLOR_AT = 32;
export const MONTH = 30;
const DAY_MS = 86_400_000;
const CLEARLY_CALM = 60;
const CLEARLY_ROUGH = 40;

export interface MoodBand {
  readonly from: number;
  readonly to: number;
  readonly label: string;
}

export const MOOD_BANDS: readonly MoodBand[] = [
  { from: 0, to: 25, label: "극단적 공포" },
  { from: 25, to: 45, label: "공포" },
  { from: 45, to: 55, label: "중립" },
  { from: 55, to: 75, label: "탐욕" },
  { from: 75, to: 100, label: "극단적 탐욕" },
];

export const bandOf = (score: number): MoodBand => MOOD_BANDS.find(({ to }) => Math.round(score) < to) ?? MOOD_BANDS[MOOD_BANDS.length - 1]!;

export function moodColor(score: number): string {
  const lean = Math.max(-1, Math.min(1, (score - NEUTRAL) / FULL_COLOR_AT));
  return `color-mix(in srgb, var(${lean < 0 ? "--down" : "--up"}) ${Math.round(Math.abs(lean) * 100)}%, var(--fg-calm))`;
}

export function dayBefore(days: readonly MarketFearGreedDay[], calendarDays: number): MarketFearGreedDay | null {
  const latest = days.at(-1);
  if (latest === undefined) return null;
  const wanted = new Date(Date.parse(latest.date) - calendarDays * DAY_MS).toISOString().slice(0, 10);
  return days.findLast(({ date }) => date <= wanted) ?? null;
}

export function moodStory(score: number, monthAgo: number | null): string {
  const side = (value: number) => (Math.round(value) < 45 ? "fear" : Math.round(value) < 55 ? "calm" : "greed");
  const [now, before] = [side(score), monthAgo === null ? null : side(monthAgo)];
  if (now === "fear") return before === "fear" ? "공포가 이어지고 있습니다" : "시장이 겁을 먹었습니다";
  if (now === "greed") return before === "greed" ? "탐욕이 이어지고 있습니다" : "시장이 욕심을 내고 있습니다";
  if (before === "fear") return "한 달 만에 공포에서 벗어났습니다";
  return before === "greed" ? "한 달 만에 탐욕이 식었습니다" : "공포도 탐욕도 아닙니다";
}

export type ReadingKey = keyof MarketFearGreedReadings;

const size = (value: number): string => Math.abs(value).toFixed(1);
const signed = (value: number): string => `${value < 0 ? "−" : "+"}${size(value)}`;
const swingNote = (score: number): string => (score >= CLEARLY_CALM ? " · 1년 중 낮은 편" : score <= CLEARLY_ROUGH ? " · 1년 중 높은 편" : "");

export const MOOD_READINGS: readonly { readonly key: ReadingKey; readonly label: string; readonly detail: (readings: MarketFearGreedReadings) => string }[] = [
  { key: "trendPct", label: "추세", detail: ({ trendPct: { value } }) => `코스피가 125일 평균보다 ${size(value)}% ${value < 0 ? "낮음" : "높음"}` },
  { key: "newExtremes", label: "신고가와 신저가", detail: ({ newExtremes: { highs, lows } }) => `5일 평균 신고가 ${Math.round(highs)} · 신저가 ${Math.round(lows)}` },
  { key: "risingMoneyPct", label: "오른 종목의 힘", detail: ({ risingMoneyPct: { value } }) => `최근 거래대금의 ${Math.round(value)}%가 오른 종목` },
  { key: "volatilityPct", label: "출렁임", detail: ({ volatilityPct: { value, score } }) => `20일 변동성 연 ${Math.round(value)}%${swingNote(score)}` },
  { key: "leverageTimes", label: "레버리지와 인버스", detail: ({ leverageTimes: { value } }) => `레버리지 거래대금이 ${size(value)}배` },
  { key: "overTreasuryPct", label: "주식과 국채", detail: ({ overTreasuryPct: { value } }) => `20일 동안 주식이 ${size(value)}%p ${value < 0 ? "뒤짐" : "앞섬"}` },
  { key: "creditGrowthPct", label: "빚내서 투자", detail: ({ creditGrowthPct: { value } }) => `신용융자 20일 동안 ${signed(value)}%` },
];

export interface MonthTick {
  readonly month: number;
  readonly at: number;
}

export function oddMonthTicks(days: readonly MarketFearGreedDay[]): readonly MonthTick[] {
  const monthOf = (at: number) => Number(days[at]!.date.slice(5, 7));
  return days.flatMap((_, at) => (at > 0 && monthOf(at) !== monthOf(at - 1) && monthOf(at) % 2 === 1 ? [{ month: monthOf(at), at }] : []));
}

export interface GaugeSpot {
  readonly x: number;
  readonly y: number;
}

export const GAUGE = { width: 148, height: 81, centerX: 74, centerY: 66, radius: 60, pathRadius: 49, scoreBaseline: 55, wordBaseline: 77 } as const;

export function gaugeSpot(score: number, radius: number): GaugeSpot {
  const angle = Math.PI * (1 - score / 100);
  return { x: GAUGE.centerX + radius * Math.cos(angle), y: GAUGE.centerY - radius * Math.sin(angle) };
}

export function gaugeArc(from: number, to: number, radius: number): string {
  const [start, end] = [gaugeSpot(from, radius), gaugeSpot(to, radius)];
  return `M${start.x.toFixed(2)} ${start.y.toFixed(2)}A${radius} ${radius} 0 0 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}
