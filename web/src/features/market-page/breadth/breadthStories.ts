import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketFeaturedNote } from "../../../api/generated/MarketFeaturedNote";
import type { MarketIndexMover } from "../../../api/generated/MarketIndexMover";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import { MINUS } from "../../../lib/format";
import { partner, subject, topic } from "../../../lib/josa";
import { formatCount, signedRate } from "../marketFormat";

export const LISTED_KINDS = ["newHigh", "newLow"] as const;
export type ListedKind = (typeof LISTED_KINDS)[number];

export const LISTED_LABEL: Record<ListedKind, string> = { newHigh: "신고가", newLow: "신저가" };

const HALF = 0.5;
const SAME_SHARE = 0.03;
const SHARE_WORDS = [
  { from: 0.74, words: "넷 중 세 종목" },
  { from: 0.63, words: "셋 중 두 종목" },
  { from: 0.5, words: "절반 넘는 종목" },
] as const;

export interface UpDown {
  readonly up: number;
  readonly down: number;
  readonly total: number;
}

const sum = (counts: readonly number[]): number => counts.reduce((total, count) => total + count, 0);

export function upDownOf(counts: readonly number[]): UpDown {
  return { down: sum(counts.slice(0, 4)), up: sum(counts.slice(5)), total: sum(counts) };
}

export function dayTitle(today: MarketBreadthToday): string {
  const { up, down, total } = upDownOf(today.counts);
  const kospi = today.kospi?.changeRate ?? 0;
  if (total === 0 || Math.abs(up - down) / total < SAME_SHARE) return "오른 종목과 내린 종목이 비슷합니다";
  const rising = up > down;
  const share = Math.max(up, down) / total;
  const who = SHARE_WORDS.find(({ from }) => share >= from)?.words ?? `${rising ? "오른" : "내린"} 종목`;
  const ending = share >= HALF ? (rising ? "올랐습니다" : "내렸습니다") : "더 많습니다";
  if (kospi !== 0 && kospi > 0 !== rising) return `코스피는 ${kospi > 0 ? "올랐지만" : "내렸지만"} ${share >= HALF ? topic(who) : subject(who)} ${ending}`;
  return `${subject(who)} ${ending}`;
}

export function kospiCause(kospi: MarketIndexMovers | null): string | null {
  if (kospi === null) return null;
  const { changeRate, rising, falling } = kospi;
  const [first, second] = (changeRate > 0 ? rising : falling).toSorted((a, b) => Math.abs(b.indexPointsPct) - Math.abs(a.indexPointsPct));
  if (first === undefined || second === undefined) return null;
  const pulled = Math.abs(first.indexPointsPct + second.indexPointsPct);
  const whole = Math.abs(changeRate);
  if (pulled < whole * HALF || pulled > whole) return null;
  return `코스피 ${signedRate(changeRate)} 가운데 ${pulled.toFixed(2)}%p가 ${partner(first.name)} ${second.name} 몫입니다`;
}

export const dayStory = (today: MarketBreadthToday): string => [dayTitle(today), kospiCause(today.kospi)].filter((sentence) => sentence !== null).join(". ");

export interface RateBand {
  readonly range: string;
  readonly spoken: string;
  readonly tone: "up" | "down" | "flat";
  readonly step: number;
  readonly count: number;
}

const BAND_NAMES = [
  [`${MINUS}10%~`, "10% 이상 내린 종목"],
  [`${MINUS}5~10%`, "5~10% 내린 종목"],
  [`${MINUS}2~5%`, "2~5% 내린 종목"],
  [`${MINUS}0~2%`, "2%까지 내린 종목"],
  ["보합", "보합"],
  ["+0~2%", "2%까지 오른 종목"],
  ["+2~5%", "2~5% 오른 종목"],
  ["+5~10%", "5~10% 오른 종목"],
  ["+10%~", "10% 이상 오른 종목"],
] as const;
const FLAT_BAND = 4;

export const bandsOf = (counts: MarketBreadthToday["counts"]): readonly RateBand[] =>
  BAND_NAMES.map(([range, spoken], at) => ({
    range,
    spoken,
    tone: at === FLAT_BAND ? "flat" : at < FLAT_BAND ? "down" : "up",
    step: Math.abs(at - FLAT_BAND),
    count: counts[at]!,
  }));

export interface MoverBar {
  readonly mover: MarketIndexMover;
  readonly left: number;
  readonly width: number;
}

export function moverBars(movers: MarketIndexMovers, shown: number): { readonly zero: number; readonly bars: readonly MoverBar[] } {
  const largest = [...movers.rising, ...movers.falling].toSorted((a, b) => Math.abs(b.indexPointsPct) - Math.abs(a.indexPointsPct)).slice(0, shown);
  const points = largest.map((mover) => mover.indexPointsPct);
  const [low, high] = [Math.min(0, ...points), Math.max(0, ...points)];
  const percentOf = (value: number): number => (value / (high - low || 1)) * 100;
  return {
    zero: percentOf(-low),
    bars: largest.map((mover) => ({ mover, left: percentOf(Math.min(0, mover.indexPointsPct) - low), width: percentOf(Math.abs(mover.indexPointsPct)) })),
  };
}

export function noteText(note: MarketFeaturedNote): string {
  switch (note.kind) {
    case "limitStreak":
      return `연속 ${note.days}일`;
    case "newExtreme":
      return `${note.days}일 기준`;
    case "volumeSurge":
      return `전일 대비 ${formatCount(Math.round(note.surgeRate))}%`;
    case "vi":
      return `${note.viKind === "static" ? "정적" : "동적"} · ${note.count}회`;
  }
}

export const signedPointsPct = (points: number): string => `${points > 0 ? "+" : points < 0 ? MINUS : ""}${Math.abs(points).toFixed(2)}%p`;
