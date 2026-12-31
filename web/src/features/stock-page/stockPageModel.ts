import type { Bar } from "../../api/generated/Bar";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { FinancialPoint } from "../../api/generated/FinancialPoint";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { InvestorNetSharesDay } from "../../api/generated/InvestorNetSharesDay";
import type { KstDate } from "../../api/generated/KstDate";
import type { StockStory } from "../../api/generated/StockStory";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import type { StockStoryPoint } from "../../api/generated/StockStoryPoint";
import type { StockStorySource } from "../../api/generated/StockStorySource";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Direction } from "../../lib/format";
import { object, partner, subject, topic, toward } from "../../lib/josa";
import { kstIsoDate } from "../../lib/kst";
import { parseKstDate, shiftCalendarMonths } from "../../lib/kstDate";
import { formatSignedWon, type YearRange } from "../symbol-card/symbolCardModel";

const FALLING_TYPES: ReadonlySet<string> = new Set(["이익은 느는데 외면받음", "주가와 이익이 함께 내려감", "적자 속에 내려감"]);
const RISING_TYPES: ReadonlySet<string> = new Set(["숫자가 받쳐 주는 상승", "기대가 앞선 상승", "적자 속 기대로 오름"]);

export const storyDirection = (type: string): Direction => (RISING_TYPES.has(type) ? "up" : FALLING_TYPES.has(type) ? "down" : "flat");

export interface DayClose {
  readonly date: KstDate;
  readonly close: number;
  readonly volume: number;
}

export const dayCloses = (bars: readonly Bar[]): readonly DayClose[] => bars.map((bar) => ({ date: kstIsoDate(bar.t), close: bar.c, volume: bar.v }));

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

export function daysInRange(days: readonly DayClose[], id: PriceRangeId): readonly DayClose[] {
  const last = days.at(-1);
  if (last === undefined) return [];
  const from = shiftCalendarMonths(last.date, -monthsOf(id));
  return days.filter(({ date }) => date >= from);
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
}

const SHOWN_QUARTERS = 12;
export const RECENT_QUARTERS = 4;

function quarterValues(page: FinancialsPage | undefined, metric: FinancialMetric): readonly QuarterValue[] {
  return pointsOf(page, metric)
    .flatMap((point) => {
      const quarter = QUARTER_BY_REPORT[point.reportCode];
      return quarter === undefined || point.status !== "available" || point.value === null ? [] : [{ year: point.businessYear, quarter, value: point.value }];
    })
    .toSorted((a, b) => a.year - b.year || a.quarter - b.quarter);
}

export const quarterProfits = (page: FinancialsPage | undefined): readonly QuarterValue[] => quarterValues(page, "operating_income").slice(-SHOWN_QUARTERS);

export const latestDebtRatio = (page: FinancialsPage | undefined): QuarterValue | null => quarterValues(page, "debt_ratio").at(-1) ?? null;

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

export type InvestorKey = "foreign" | "institution" | "individual";

export const INVESTORS: readonly { readonly key: InvestorKey; readonly name: string }[] = [
  { key: "institution", name: "기관" },
  { key: "foreign", name: "외국인" },
  { key: "individual", name: "개인" },
];

export type InvestorNet = Pick<InvestorNetSharesDay, "day" | InvestorKey>;

export function cumulativeNet(days: readonly InvestorNet[]): readonly InvestorNet[] {
  const total = { foreign: 0, institution: 0, individual: 0 };
  return days.toSorted((a, b) => a.day.localeCompare(b.day)).map((net) => {
    for (const { key } of INVESTORS) total[key] += net[key];
    return { day: net.day, ...total };
  });
}

export function investorHeadline(last: InvestorNet, format: (amount: number) => string): string {
  const ranked = INVESTORS.map(({ key, name }) => ({ name, amount: last[key] })).toSorted((a, b) => b.amount - a.amount);
  const [buyer, seller] = [ranked[0]!, ranked.at(-1)!];
  if (buyer.amount <= 0) return `${subject(seller.name)} ${object(format(-seller.amount))} 가장 많이 팔았습니다`;
  if (seller.amount >= 0) return `${subject(buyer.name)} ${object(format(buyer.amount))} 가장 많이 샀습니다`;
  return `${subject(buyer.name)} ${object(format(buyer.amount))} 사고 ${subject(seller.name)} ${object(format(-seller.amount))} 팔았습니다`;
}

const MOST_PEERS = 11;

export interface ThemePeers {
  readonly theme: string;
  readonly members: readonly Pick<HeatmapBoardMember, "symbol" | "name">[];
  readonly omitted: number;
}

export function themePeers(themes: readonly HeatmapBoardTheme[], code: SymbolCode): ThemePeers | null {
  const theme = themes.find(({ members }) => members.length > 1 && members.some(({ symbol }) => symbol === code));
  if (theme === undefined) return null;
  const own = theme.members.find(({ symbol }) => symbol === code)!;
  const others = theme.members.filter(({ symbol }) => symbol !== code).toSorted((a, b) => (b.tradedMillionWon ?? 0) - (a.tradedMillionWon ?? 0));
  return { theme: theme.name, members: [own, ...others.slice(0, MOST_PEERS)], omitted: Math.max(0, others.length - MOST_PEERS) };
}

export const PEER_DAYS = 20;

export function rateOverDays(closes: readonly number[]): number | null {
  const recent = closes.slice(-(PEER_DAYS + 1));
  const [first, last] = [recent[0], recent.at(-1)];
  return recent.length <= PEER_DAYS || !first || last === undefined ? null : (last / first - 1) * 100;
}

export interface PeerRate {
  readonly code: SymbolCode;
  readonly name: string;
  readonly rate: number;
}

export function peerHeadline(rates: readonly PeerRate[], code: SymbolCode): string | null {
  const place = rates.findIndex((peer) => peer.code === code);
  return place === -1 ? null : `${topic(rates[place]!.name)} ${rates.length}종목 가운데 ${place + 1}번째입니다`;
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

export const sourceName = (source: StockStorySource): string => (source.press === null ? source.label : [source.press, source.date && dayName(source.date)].filter(Boolean).join(" "));

export const datedSources = (story: StockStory, point: StockStoryPoint): readonly StockStorySource[] => sourcesOf(story, point.sources).filter(({ date }) => date !== null);
