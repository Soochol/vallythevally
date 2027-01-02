import type { Bar } from "../../api/generated/Bar";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { FinancialPoint } from "../../api/generated/FinancialPoint";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { KstDate } from "../../api/generated/KstDate";
import type { StockStory } from "../../api/generated/StockStory";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import type { StockStoryPoint } from "../../api/generated/StockStoryPoint";
import type { StockStorySource } from "../../api/generated/StockStorySource";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Direction } from "../../lib/format";
import { partner, toward } from "../../lib/josa";
import { addKstDays, kstIsoDate } from "../../lib/kst";
import { parseKstDate, shiftCalendarMonths } from "../../lib/kstDate";
import { formatSignedWon, type YearRange } from "../symbol-card/symbolCardModel";

const FALLING_TYPES: ReadonlySet<string> = new Set(["이익은 느는데 외면받음", "주가와 이익이 함께 내려감", "적자 속에 내려감"]);
const RISING_TYPES: ReadonlySet<string> = new Set(["숫자가 받쳐 주는 상승", "기대가 앞선 상승", "적자 속 기대로 오름"]);

export const storyDirection = (type: string): Direction => (RISING_TYPES.has(type) ? "up" : FALLING_TYPES.has(type) ? "down" : "flat");

export interface DayClose {
  readonly date: KstDate;
  readonly close: number;
  readonly volume: number;
  readonly high: number;
  readonly low: number;
}

export const dayCloses = (bars: readonly Bar[]): readonly DayClose[] => bars.map((bar) => ({ date: kstIsoDate(bar.t), close: bar.c, volume: bar.v, high: bar.h, low: bar.l }));

export const PRICE_RANGES = [
  { id: "3m", label: "3개월", months: 3 },
  { id: "6m", label: "6개월", months: 6 },
  { id: "1y", label: "1년", months: 12 },
  { id: "2y", label: "2년", months: 24 },
  { id: "3y", label: "3년", months: 36 },
  { id: "5y", label: "5년", months: 60 },
] as const;

export type PriceRangeId = (typeof PRICE_RANGES)[number]["id"];

export const EVENT_RANGE: PriceRangeId = "3m";
const EVENT_MONTHS = 12;

const monthsOf = (id: PriceRangeId): number => PRICE_RANGES.find((range) => range.id === id)!.months;

export const showsEvents = (id: PriceRangeId): boolean => monthsOf(id) <= EVENT_MONTHS;

export function daysInRange<Day extends Pick<DayClose, "date">>(days: readonly Day[], id: PriceRangeId): readonly Day[] {
  const last = days.at(-1);
  if (last === undefined) return [];
  const from = shiftCalendarMonths(last.date, -monthsOf(id));
  return days.filter(({ date }) => date >= from);
}

const LATE_START_DAYS = 14;

export function periodText(days: readonly Pick<DayClose, "date">[], id: PriceRangeId): string {
  const [first, last] = [days[0], days.at(-1)];
  const label = PRICE_RANGES.find((range) => range.id === id)!.label;
  if (first === undefined || last === undefined) return `${label} 동안`;
  const latestStart = addKstDays(shiftCalendarMonths(last.date, -monthsOf(id)), LATE_START_DAYS);
  return first.date <= latestStart ? `${label} 동안` : `${Number(first.date.slice(0, 4))}년 ${Number(first.date.slice(5, 7))}월부터`;
}

interface EventMark {
  readonly index: number;
  readonly events: readonly StockStoryEvent[];
}

export function eventMarks(days: readonly DayClose[], events: readonly StockStoryEvent[]): readonly EventMark[] {
  const first = days[0];
  if (first === undefined) return [];
  const byIndex = new Map<number, StockStoryEvent[]>();
  for (const event of events) {
    if (event.date < first.date) continue;
    const found = days.findIndex(({ date }) => date >= event.date);
    if (found === -1) continue;
    byIndex.set(found, [...(byIndex.get(found) ?? []), event]);
  }
  return [...byIndex].toSorted(([a], [b]) => a - b).map(([index, marked]) => ({ index, events: marked }));
}

const sharesSource = (event: StockStoryEvent, point: StockStoryPoint): boolean => event.sources.some((id) => point.sources.includes(id));

export interface PickedPoint {
  readonly point: StockStoryPoint;
  readonly sources: readonly StockStorySource[];
}

export interface StoryMark extends EventMark {
  readonly articles: readonly StockStorySource[];
  readonly lit: boolean;
}

function articlesByIndex(days: readonly DayClose[], sources: readonly StockStorySource[]): ReadonlyMap<number, readonly StockStorySource[]> {
  const byIndex = new Map<number, StockStorySource[]>();
  const first = days[0];
  if (first === undefined) return byIndex;
  for (const source of sources) {
    const { date: published } = source;
    if (published === null || published < first.date) continue;
    const next = days.findIndex(({ date }) => date >= published);
    const index = next === -1 ? days.length - 1 : next;
    byIndex.set(index, [...(byIndex.get(index) ?? []), source]);
  }
  return byIndex;
}

export function storyMarks(days: readonly DayClose[], events: readonly StockStoryEvent[], picked: PickedPoint | null): readonly StoryMark[] {
  const marked = eventMarks(days, events);
  if (picked === null) return marked.map((mark) => ({ ...mark, articles: [], lit: true }));
  const articles = articlesByIndex(days, picked.sources);
  const withEvents = marked.map(({ index, events: happened }): StoryMark => ({
    index,
    events: happened,
    articles: (articles.get(index) ?? []).filter(({ id }) => !happened.some(({ sources }) => sources.includes(id))),
    lit: articles.has(index) || happened.some((event) => sharesSource(event, picked.point)),
  }));
  const eventDays = new Set(marked.map(({ index }) => index));
  const added = [...articles].flatMap(([index, found]): StoryMark[] => (eventDays.has(index) ? [] : [{ index, events: [], articles: found, lit: true }]));
  return [...withEvents, ...added].toSorted((a, b) => a.index - b.index);
}

const pointsOf = (page: FinancialsPage | undefined, metric: FinancialMetric): readonly FinancialPoint[] => page?.series.find((series) => series.metric === metric)?.points ?? [];

const QUARTER_BY_REPORT: Readonly<Record<string, number>> = { "11013": 1, "11012": 2, "11014": 3, "11011": 4 };

export interface QuarterValue {
  readonly year: number;
  readonly quarter: number;
  readonly value: number;
  readonly isRestated?: boolean;
}

const SHOWN_QUARTERS = 12;
export const RECENT_QUARTERS = 4;

export function quarterValues(page: FinancialsPage | undefined, metric: FinancialMetric): readonly QuarterValue[] {
  return pointsOf(page, metric)
    .flatMap((point) => {
      const quarter = QUARTER_BY_REPORT[point.reportCode];
      return quarter === undefined || point.status !== "available" || point.value === null ? [] : [{ year: point.businessYear, quarter, value: point.value }];
    })
    .toSorted((a, b) => a.year - b.year || a.quarter - b.quarter);
}

export const quarterProfits = (page: FinancialsPage | undefined): readonly QuarterValue[] => quarterValues(page, "operating_income").slice(-SHOWN_QUARTERS);

export const quarterName = ({ year, quarter }: QuarterValue): string => `${year}년 ${quarter}분기`;

export function profitHeadline(quarters: readonly QuarterValue[]): string | null {
  const last = quarters.at(-1);
  if (last === undefined) return null;
  const now = `${last.quarter}분기 영업이익은 ${formatSignedWon(last.value)}`;
  const before = quarters.find(({ year, quarter }) => year === last.year - 1 && quarter === last.quarter);
  if (before === undefined) return `${now}입니다`;
  const past = formatSignedWon(before.value);
  const compared = last.value > before.value ? `${past}보다 많습니다` : last.value < before.value ? `${past}보다 적습니다` : `${partner(past)} 같습니다`;
  return `${toward(now)} 1년 전 ${compared}`;
}

export interface YearBand {
  readonly year: number;
  readonly from: number;
  readonly to: number;
  readonly profit: number | null;
}

export interface YearProfits {
  readonly byYear: ReadonlyMap<number, number>;
  readonly partial: { readonly year: number; readonly quarter: number } | null;
}

export function yearProfits(annual: FinancialsPage | undefined, quarterly: FinancialsPage | undefined): YearProfits {
  const byYear = new Map(pointsOf(annual, "operating_income").flatMap((point) => (point.status === "available" && point.value !== null ? [[point.businessYear, point.value] as const] : [])));
  const quarters = quarterValues(quarterly, "operating_income");
  const year = quarters.at(-1)?.year;
  if (year === undefined || byYear.has(year)) return { byYear, partial: null };
  const reported = quarters.filter((quarter) => quarter.year === year);
  if (!reported.every(({ quarter }, index) => quarter === index + 1)) return { byYear, partial: null };
  byYear.set(year, reported.reduce((sum, { value }) => sum + value, 0));
  return { byYear, partial: reported.length < RECENT_QUARTERS ? { year, quarter: reported.length } : null };
}

const FEWEST_BAND_DAYS = 20;

export function yearBands(days: readonly DayClose[], profits: ReadonlyMap<number, number>): readonly YearBand[] {
  const bands: { year: number; from: number; to: number }[] = [];
  for (const [index, { date }] of days.entries()) {
    const year = Number(date.slice(0, 4));
    const open = bands.at(-1);
    if (open?.year === year) open.to = index;
    else bands.push({ year, from: index, to: index });
  }
  return bands.filter(({ from, to }) => to - from >= FEWEST_BAND_DAYS).map((band) => ({ ...band, profit: profits.get(band.year) ?? null }));
}

const MOST_PEERS = 5;

export interface ThemePeers {
  readonly theme: string;
  readonly members: readonly Pick<HeatmapBoardMember, "symbol" | "name">[];
}

export function themePeers(themes: readonly HeatmapBoardTheme[], code: SymbolCode): ThemePeers | null {
  const theme = themes.find(({ members }) => members.length > 1 && members.some(({ symbol }) => symbol === code));
  if (theme === undefined) return null;
  const own = theme.members.find(({ symbol }) => symbol === code)!;
  const others = theme.members.filter(({ symbol }) => symbol !== code).toSorted((a, b) => (b.tradedMillionWon ?? 0) - (a.tradedMillionWon ?? 0));
  return { theme: theme.name, members: [own, ...others.slice(0, MOST_PEERS)] };
}

export function plainLead(range: YearRange | null, quarters: readonly QuarterValue[]): string {
  const place = range === null ? null : range.spot >= 1 ? "현재가는 52주 최고가입니다." : range.spot <= 0 ? "현재가는 52주 최저가입니다." : `현재가는 52주 범위의 아래에서 ${Math.round(range.spot * 100)}% 자리에 있습니다.`;
  const profit = profitHeadline(quarters);
  return [place, profit === null ? null : `${profit}.`].filter((sentence) => sentence !== null).join(" ");
}

export function dayName(date: KstDate): string {
  const parts = parseKstDate(date);
  return parts === null ? date : `${parts.month}월 ${parts.day}일`;
}

export const datedName = (date: KstDate): string => `${date.slice(0, 4)}년 ${dayName(date)}`;

export function sourcesOf(story: StockStory, ids: readonly string[]): readonly StockStorySource[] {
  return ids.flatMap((id) => story.sources.find((source) => source.id === id) ?? []);
}

const YEAR_MONTHS = 12;

export function sourceName({ press, label, date }: StockStorySource, told?: KstDate): string {
  if (press === null) return label;
  if (date === null) return press;
  const isOld = told !== undefined && date < shiftCalendarMonths(told, -YEAR_MONTHS);
  return `${press} ${isOld ? datedName(date) : dayName(date)}`;
}

export const datedSources = (story: StockStory, point: StockStoryPoint): readonly StockStorySource[] => sourcesOf(story, point.sources).filter(({ date }) => date !== null);
