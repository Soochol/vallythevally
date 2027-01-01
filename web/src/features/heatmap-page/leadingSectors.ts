import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectorMember } from "../../api/generated/LeadingSectorMember";
import type { LeadingSectorsDay } from "../../api/generated/LeadingSectorsDay";
import type { LeadingSectorStars } from "../../api/generated/LeadingSectorStars";

const CLUSTER_HIGH_RATE = 8;
const STILL_RISING_RATE = 5;
const FEWEST_SHOWN = 3;
const MOST_SHOWN = 5;

export const STAR_QUESTIONS: readonly (readonly [key: keyof LeadingSectorStars, label: string])[] = [
  ["recent", "새 소식"],
  ["settled", "확정"],
  ["direct", "직접"],
  ["money", "돈"],
  ["newMarket", "새 시장"],
];

export const starCount = (stars: LeadingSectorStars): number => STAR_QUESTIONS.filter(([key]) => stars[key].met).length;

export const sectorTraded = (sector: LeadingSector): number => sector.members.reduce((sum, member) => sum + member.tradedMillionWon, 0);

export function shownMembers(members: readonly LeadingSectorMember[]): LeadingSectorMember[] {
  return [...members]
    .sort((a, b) => b.changeRate - a.changeRate)
    .slice(0, MOST_SHOWN)
    .filter((member, index) => index < FEWEST_SHOWN || member.changeRate >= STILL_RISING_RATE);
}

export function slippedFromHigh(members: readonly LeadingSectorMember[]): boolean {
  const cluster = members.filter((member) => member.highRate >= CLUSTER_HIGH_RATE);
  const slipped = cluster.filter((member) => member.changeRate < STILL_RISING_RATE);
  return cluster.length > 0 && slipped.length * 2 >= cluster.length;
}

export function sectorsByNews(day: LeadingSectorsDay): { readonly sameDay: LeadingSector[]; readonly earlier: LeadingSector[] } {
  const strongestFirst = [...day.sectors].sort((a, b) => starCount(b.stars) - starCount(a.stars) || sectorTraded(b) - sectorTraded(a));
  return {
    sameDay: strongestFirst.filter((sector) => sector.article.date === day.date),
    earlier: strongestFirst.filter((sector) => sector.article.date !== day.date),
  };
}

export interface NewsGroup {
  readonly label: string;
  readonly sectors: readonly LeadingSector[];
}

export function newsGroups(day: LeadingSectorsDay, isToday: boolean): NewsGroup[] {
  const { sameDay, earlier } = sectorsByNews(day);
  return [
    { label: isToday ? "오늘 나온 소식" : "당일 나온 소식", sectors: sameDay },
    { label: "3주 안에 나온 소식", sectors: earlier },
  ].filter((group) => group.sectors.length > 0);
}

function cardsPerRow(count: number, width: number, narrowest: number, gap: number): number {
  const most = Math.max(1, Math.floor((width + gap) / (narrowest + gap)));
  return Math.ceil(count / Math.ceil(count / most));
}

export function cardRows<T>(cards: readonly T[], width: number, narrowest: number, gap: number): T[][] {
  const perRow = cardsPerRow(cards.length, width, narrowest, gap);
  return Array.from({ length: Math.ceil(cards.length / perRow) }, (_, row) => cards.slice(row * perRow, (row + 1) * perRow));
}

export function koreanMonthDay(date: string): string {
  const [, month, day] = date.split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}
