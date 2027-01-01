import type { MarketBreadthDay } from "../../../api/generated/MarketBreadthDay";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketFeaturedNote } from "../../../api/generated/MarketFeaturedNote";
import type { MarketIndexMover } from "../../../api/generated/MarketIndexMover";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import type { MarketLargeStock } from "../../../api/generated/MarketLargeStock";
import { MINUS } from "../../../lib/format";
import { partner, subject, topic } from "../../../lib/josa";
import { formatCount } from "../marketFormat";

export const LISTED_KINDS = ["newHigh", "newLow", "vi"] as const;
export type ListedKind = (typeof LISTED_KINDS)[number];
export type FeaturedKind = ListedKind | "limitUp";

export const LISTED_LABEL: Record<ListedKind, string> = { newHigh: "신고가", newLow: "신저가", vi: "VI 발동" };

const FEATURED_SENTENCE: Record<FeaturedKind, string> = {
  limitUp: "종목이 상한가입니다",
  newHigh: "종목이 신고가를 새로 썼습니다",
  newLow: "종목이 신저가까지 밀렸습니다",
  vi: "종목에 VI가 발동했습니다",
};

const FEATURED_NONE: Record<FeaturedKind, string> = {
  limitUp: "상한가 종목이 없습니다",
  newHigh: "신고가를 새로 쓴 종목이 없습니다",
  newLow: "신저가로 밀린 종목이 없습니다",
  vi: "VI가 발동한 종목이 없습니다",
};

const NEARLY_ALL = 0.8;
const HALF = 0.5;
const SAME_SHARE = 0.03;
const SHARE_WORDS = [
  { from: 0.74, words: "넷 중 세 종목" },
  { from: 0.63, words: "셋 중 두 종목" },
  { from: 0.5, words: "절반 넘는 종목" },
] as const;
const STREAK_WORDS = ["", "", "이틀째 ", "사흘째 ", "나흘째 "] as const;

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

export const isFalling = (movers: MarketIndexMovers): boolean => movers.changeRate < 0;

export const leadingMovers = (movers: MarketIndexMovers): readonly MarketIndexMover[] => (isFalling(movers) ? movers.falling : movers.rising);

const opposingMovers = (movers: MarketIndexMovers): readonly MarketIndexMover[] => (isFalling(movers) ? movers.rising : movers.falling);

const pointsOf = (movers: readonly MarketIndexMover[]): number => sum(movers.map((mover) => mover.indexPointsPct));

export function firstTwo(movers: MarketIndexMovers): { readonly names: string; readonly points: number } | null {
  const [first, second] = leadingMovers(movers);
  if (first === undefined || second === undefined) return null;
  return { names: `${partner(first.name)} ${second.name}`, points: first.indexPointsPct + second.indexPointsPct };
}

export function moversTitle(index: string, movers: MarketIndexMovers): string {
  const two = firstTwo(movers);
  if (two === null) return `${subject(index)} 거의 움직이지 않았습니다`;
  const falling = isFalling(movers);
  const share = movers.changeRate === 0 ? 0 : two.points / movers.changeRate;
  if (share >= NEARLY_ALL && share <= 1) return `${index} ${falling ? "하락" : "상승"}은 거의 ${two.names} 몫입니다`;
  if (share >= HALF && share <= 1) return `${index} ${falling ? "하락" : "상승"}의 절반 넘게 ${two.names} 몫입니다`;
  return `${subject(two.names)} ${index === "코스피" ? "코스피를" : "코스닥을"} 가장 많이 ${falling ? "내렸습니다" : "올렸습니다"}`;
}

export interface MoverBar {
  readonly key: string;
  readonly label: string;
  readonly from: number;
  readonly to: number;
  readonly kind: "stock" | "rest" | "index";
}

export function moverBars(index: string, movers: MarketIndexMovers, mainCount: number, opposingCount: number): readonly MoverBar[] {
  const main = leadingMovers(movers).slice(0, mainCount);
  const opposing = opposingMovers(movers).slice(0, opposingCount).toReversed();
  const rest = movers.changeRate - pointsOf(main) - pointsOf(opposing);
  const steps = [
    ...main.map((mover) => ({ key: mover.code, label: mover.name, value: mover.indexPointsPct, kind: "stock" as const })),
    { key: "rest", label: "나머지", value: rest, kind: "rest" as const },
    ...opposing.map((mover) => ({ key: mover.code, label: mover.name, value: mover.indexPointsPct, kind: "stock" as const })),
  ];
  let reached = 0;
  const bars: MoverBar[] = steps.map(({ value, ...step }) => {
    const from = reached;
    reached += value;
    return { ...step, from, to: reached };
  });
  return [...bars, { key: "index", label: index, from: 0, to: movers.changeRate, kind: "index" }];
}

export function featuredTitle(kind: FeaturedKind, total: number, truncated: boolean): string {
  if (total === 0) return FEATURED_NONE[kind];
  return `${formatCount(total)}${truncated ? "개가 넘는 " : ""}${FEATURED_SENTENCE[kind]}`;
}

export function marketCapTitle(largest: readonly MarketLargeStock[]): string {
  const [first, second] = largest;
  if (first === undefined) return "시가총액이 아직 없습니다";
  if (second === undefined || second.market !== first.market) return `${first.name}의 시가총액이 가장 큽니다`;
  return `${subject(`${partner(first.name)} ${second.name}`)} ${first.market === "kospi" ? "코스피" : "코스닥"}의 ${Math.round(first.marketSharePct + second.marketSharePct)}%입니다`;
}

export const mostMovedTitle = (name: string, rising: boolean): string => `${subject(name)} 가장 많이 ${rising ? "올랐습니다" : "내렸습니다"}`;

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

function streakOf(days: readonly MarketBreadthDay[]): number {
  const sign = Math.sign(days.at(-1)?.median ?? 0);
  const broken = days.toReversed().findIndex((day) => Math.sign(day.median) !== sign);
  return broken === -1 ? days.length : broken;
}

export function daysTitle(days: readonly MarketBreadthDay[]): string {
  const last = days.at(-1);
  if (last === undefined || last.median === 0) return "가운데 종목은 제자리입니다";
  const streak = streakOf(days);
  const words = STREAK_WORDS[streak] ?? `${streak}일째 `;
  const rising = last.median > 0;
  const kospi = last.kospiRate ?? 0;
  if (kospi !== 0 && kospi > 0 !== rising) return `가운데 종목은 ${words}${rising ? "오르고" : "내리고"} 코스피만 ${rising ? "내렸습니다" : "올랐습니다"}`;
  return `가운데 종목이 ${words}${rising ? "올랐습니다" : "내렸습니다"}`;
}

export const dayLabel = (date: string): string => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;

export const signedPointsPct = (points: number): string => `${points > 0 ? "+" : points < 0 ? MINUS : ""}${Math.abs(points).toFixed(2)}%p`;
