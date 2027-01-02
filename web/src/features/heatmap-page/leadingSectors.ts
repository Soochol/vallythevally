import type { IntradaySector } from "../../api/generated/IntradaySector";
import type { IntradaySectorArticle } from "../../api/generated/IntradaySectorArticle";
import type { IntradaySectorsDay } from "../../api/generated/IntradaySectorsDay";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectors } from "../../api/generated/LeadingSectors";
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

export const sectorTraded = (sector: { readonly members: readonly LeadingSectorMember[] }): number => sector.members.reduce((sum, member) => sum + member.tradedMillionWon, 0);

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

export interface SectorNews {
  readonly label: string | null;
  readonly summary: string;
  readonly press: string;
  readonly date: string;
  readonly article: IntradaySectorArticle;
}

export interface ShownSector {
  readonly name: string;
  readonly members: readonly LeadingSectorMember[];
  readonly stars: LeadingSectorStars | null;
  readonly news: SectorNews | null;
}

export interface NewsGroup {
  readonly label: string;
  readonly sectors: readonly ShownSector[];
}

export interface ShownDay {
  readonly date: string;
  readonly isToday: boolean;
  readonly asOf: number;
  readonly groups: readonly NewsGroup[];
}

const settledSector = ({ name, members, stars, summary, article: { press, date, url } }: LeadingSector): ShownSector => ({
  name,
  members,
  stars,
  news: { label: null, summary, press, date, article: { kind: "web", url } },
});

export const averageRate = (members: readonly LeadingSectorMember[]): number => (members.length === 0 ? 0 : members.reduce((sum, member) => sum + member.changeRate, 0) / members.length);

export const risingCount = (members: readonly LeadingSectorMember[]): number => members.filter((member) => member.changeRate > 0).length;

function intradayLabel(newsDate: string, day: string, isToday: boolean): string {
  if (newsDate !== day) return `이어지는 소식(${koreanMonthDay(newsDate)})`;
  return isToday ? "오늘 소식" : "당일 소식";
}

function intradaySectors(day: IntradaySectorsDay, isToday: boolean): ShownSector[] {
  const shown = ({ name, members, reason }: IntradaySector): ShownSector => ({
    name,
    members,
    stars: null,
    news: reason && { ...reason, label: intradayLabel(reason.date, day.date, isToday) },
  });
  return day.sectors.map(shown).sort((a, b) => averageRate(b.members) - averageRate(a.members));
}

function newsGroups(day: LeadingSectorsDay, isToday: boolean): NewsGroup[] {
  const { sameDay, earlier } = sectorsByNews(day);
  return [
    { label: isToday ? "오늘 나온 소식" : "당일 나온 소식", sectors: sameDay.map(settledSector) },
    { label: "3주 안에 나온 소식", sectors: earlier.map(settledSector) },
  ].filter((group) => group.sectors.length > 0);
}

export function shownDay({ today, latest, isToday, intraday }: LeadingSectors): ShownDay | null {
  const settled = latest && { date: latest.date, isToday, asOf: latest.asOf, groups: newsGroups(latest, isToday) };
  if (!intraday || (latest !== null && latest.date > intraday.date)) return settled;
  const happeningToday = intraday.date === today;
  const sectors = intradaySectors(intraday, happeningToday);
  if (settled?.date === intraday.date) return { ...settled, groups: [...settled.groups, { label: "장중에 오른 섹터", sectors }] };
  return { date: intraday.date, isToday: happeningToday, asOf: intraday.asOf, groups: [{ label: "장중 주도섹터", sectors }] };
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
