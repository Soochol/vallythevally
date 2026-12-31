import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectors } from "../../api/generated/LeadingSectors";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { kstDateOf } from "../../chart/barJump";
import { readableThemeName } from "../market-page/marketFormat";
import type { HomeThemeRow, ThemeDirection } from "./homeModel";
import { reasonWords, sameSubject, tidyReason } from "./reasonText";

export interface StoryStock {
  readonly code: SymbolCode;
  readonly name: string;
  readonly rate: number;
  readonly amountWon: number;
}

export interface ThemeStory {
  readonly id: string;
  readonly name: string | null;
  readonly reason: string | null;
  readonly press: string | null;
  readonly articleMinute: number | null;
  readonly rate: number;
  readonly amountWon: number;
  readonly stocks: readonly StoryStock[];
  readonly sector: string | null;
}

export interface StoryGroup {
  readonly title: string;
  readonly stories: readonly ThemeStory[];
}

export interface ThemeAgenda {
  readonly groups: readonly StoryGroup[];
  readonly restTitle: string;
  readonly rest: readonly HomeThemeRow[];
}

export interface AgendaSources {
  readonly leading: LeadingSectors | undefined;
  readonly upReasons: readonly MoveReasonListEntry[];
  readonly downReasons: readonly MoveReasonListEntry[];
  readonly rising: readonly HomeThemeRow[];
  readonly falling: readonly HomeThemeRow[];
}

const WON_PER_MILLION = 1_000_000;
const SHARED_LIMIT = 6;
const SINGLE_LIMIT = 4;
const RISING_LIMIT = 6;
const FALLING_LIMIT = 3;
const REST_LIMIT = 8;
const SINGLE_MIN_WON = 10_000_000_000;
const SINGLE_MIN_RATE = 3;

type News = Extract<MoveReasonListEntry["primary"], { kind: "news" }>;

interface Report {
  readonly stock: StoryStock;
  readonly news: News;
  readonly since: number;
  readonly text: string | null;
}

interface Subject {
  readonly words: ReadonlySet<string>;
  readonly reports: Report[];
}

export function weightedRate(stocks: readonly StoryStock[]): number {
  const amount = stocks.reduce((sum, stock) => sum + stock.amountWon, 0);
  if (amount > 0) return stocks.reduce((sum, stock) => sum + stock.rate * stock.amountWon, 0) / amount;
  return stocks.length === 0 ? 0 : stocks.reduce((sum, stock) => sum + stock.rate, 0) / stocks.length;
}

const totalWon = (stocks: readonly StoryStock[]): number => stocks.reduce((sum, stock) => sum + stock.amountWon, 0);

const biggestFirst = (stocks: readonly StoryStock[]): StoryStock[] => stocks.toSorted((a, b) => b.amountWon - a.amountWon || a.code.localeCompare(b.code));

function reportOf(entry: MoveReasonListEntry): Report[] {
  const { primary: news } = entry;
  if (news.kind !== "news") return [];
  const text = tidyReason(news.reason, entry.name) ?? (news.articleTitle === undefined ? null : tidyReason(news.articleTitle, entry.name));
  return [{ stock: { code: entry.symbol, name: entry.name, rate: entry.changePct, amountWon: entry.tradedMillionWon * WON_PER_MILLION }, news, since: entry.since, text }];
}

function minuteOf({ news, since }: Report): number | null {
  if (news.articleTitle === undefined || (news.articleDate !== undefined && news.articleDate !== kstDateOf(since))) return null;
  const [hour, minute] = news.articleTime.split(":").map(Number);
  return hour === undefined || minute === undefined || !Number.isFinite(hour * 60 + minute) ? null : hour * 60 + minute;
}

function storyOf(id: string, reports: readonly Report[]): ThemeStory | null {
  const byAmount = reports.toSorted((a, b) => b.stock.amountWon - a.stock.amountWon);
  const amountOf = new Map<string, number>();
  for (const { text, stock } of byAmount) if (text !== null) amountOf.set(text, (amountOf.get(text) ?? 0) + stock.amountWon);
  const reason = [...amountOf].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  if (reason === undefined) return null;
  const told = byAmount.filter(({ text }) => text === reason);
  const first = told.flatMap((report) => ({ report, minute: minuteOf(report) })).filter(({ minute }) => minute !== null).toSorted((a, b) => a.minute! - b.minute!)[0];
  const stocks = byAmount.map(({ stock }) => stock);
  return {
    id,
    name: null,
    reason,
    press: (first?.report ?? told[0]!).news.press,
    articleMinute: first?.minute ?? null,
    rate: weightedRate(stocks),
    amountWon: totalWon(stocks),
    stocks,
    sector: null,
  };
}

function subjectsOf(reports: readonly Report[]): { readonly shared: Subject[]; readonly single: Report[] } {
  const bySource = new Map<string, Report[]>();
  for (const report of reports) {
    const source = report.news.articleTitle ?? report.news.reason;
    const together = bySource.get(source);
    if (together === undefined) bySource.set(source, [report]);
    else together.push(report);
  }
  const subjects = [...bySource.values()].map((together): Subject => ({ reports: together, words: reasonWords(`${together[0]!.news.reason} ${together[0]!.news.articleTitle ?? ""}`) }));
  const shared: Subject[] = [];
  for (const subject of subjects.filter(({ reports: { length } }) => length > 1).toSorted((a, b) => b.reports.length - a.reports.length)) {
    const same = shared.find(({ words }) => sameSubject(words, subject.words));
    if (same === undefined) shared.push(subject);
    else same.reports.push(...subject.reports);
  }
  const single: Report[] = [];
  for (const { reports: [report], words } of subjects.filter(({ reports: { length } }) => length === 1)) {
    const same = report!.news.articleTitle === undefined ? undefined : shared.find((subject) => sameSubject(subject.words, words));
    if (same === undefined) single.push(report!);
    else same.reports.push(report!);
  }
  return { shared, single };
}

const strongestFirst = (a: ThemeStory, b: ThemeStory): number => Math.abs(b.rate) * b.amountWon - Math.abs(a.rate) * a.amountWon || a.id.localeCompare(b.id);

export function reasonStories(entries: readonly MoveReasonListEntry[]): { readonly shared: readonly ThemeStory[]; readonly single: readonly ThemeStory[] } {
  const { shared, single } = subjectsOf(entries.flatMap(reportOf).filter(({ news }) => news.disclosure !== true));
  return {
    shared: shared
      .flatMap(({ reports }) => storyOf(`shared:${reports[0]!.news.articleTitle ?? reports[0]!.news.reason}`, reports) ?? [])
      .toSorted(strongestFirst)
      .slice(0, SHARED_LIMIT),
    single: single
      .filter(({ stock }) => stock.amountWon >= SINGLE_MIN_WON && Math.abs(stock.rate) >= SINGLE_MIN_RATE)
      .flatMap((report) => storyOf(`stock:${report.stock.code}`, [report]) ?? [])
      .toSorted(strongestFirst)
      .slice(0, SINGLE_LIMIT),
  };
}

function sectorStory(sector: LeadingSector): ThemeStory {
  const stocks = biggestFirst(sector.members.map((member) => ({ code: member.symbol, name: member.name, rate: member.changeRate, amountWon: member.tradedMillionWon * WON_PER_MILLION })));
  return {
    id: `sector:${sector.name}`,
    name: sector.name,
    reason: sector.summary,
    press: sector.article.press,
    articleMinute: null,
    rate: weightedRate(stocks),
    amountWon: totalWon(stocks),
    stocks,
    sector: sector.name,
  };
}

function themeStory(theme: HomeThemeRow, entries: readonly MoveReasonListEntry[], direction: ThemeDirection): ThemeStory {
  const sign = direction === "up" ? 1 : -1;
  const members = new Set(theme.stocks.filter((stock) => Math.sign(stock.rate) === sign).map((stock) => stock.code));
  const reports = entries.filter((entry) => members.has(entry.symbol)).flatMap(reportOf).filter(({ news }) => news.disclosure !== true);
  const told = storyOf(theme.id, reports);
  return {
    id: `theme:${theme.id}`,
    name: readableThemeName(theme.name),
    reason: told?.reason ?? null,
    press: told?.press ?? null,
    articleMinute: told?.articleMinute ?? null,
    rate: theme.rate,
    amountWon: totalWon(theme.stocks),
    stocks: theme.stocks,
    sector: null,
  };
}

const told = ({ title, stories }: StoryGroup): StoryGroup[] => (stories.length === 0 ? [] : [{ title, stories }]);

export function buildThemeAgenda({ leading, upReasons, downReasons, rising, falling }: AgendaSources): ThemeAgenda {
  const sectors = leading?.isShownDay === true ? (leading.latest?.sectors ?? []) : [];
  const fallen = told({ title: "내린 테마", stories: falling.slice(0, FALLING_LIMIT).map((theme) => themeStory(theme, downReasons, "down")) });
  if (sectors.length > 0) {
    const stories = sectors.map(sectorStory).toSorted((a, b) => b.rate - a.rate);
    const covered = new Set(stories.flatMap((story) => story.stocks.map((stock) => stock.code)));
    const named = new Set(stories.map((story) => story.name));
    return {
      groups: [...told({ title: "주도섹터", stories }), ...fallen],
      restTitle: "그 밖에 오른 테마",
      rest: rising.filter((theme) => theme.stocks[0] !== undefined && !covered.has(theme.stocks[0].code) && !named.has(readableThemeName(theme.name))).slice(0, REST_LIMIT),
    };
  }
  const { shared, single } = reasonStories(upReasons);
  const known = new Set(upReasons.map((entry) => entry.symbol));
  const risen = told({ title: "오른 테마", stories: rising.slice(0, RISING_LIMIT).map((theme) => themeStory(theme, upReasons, "up")) });
  return {
    groups: [...(shared.length > 0 ? told({ title: "함께 움직인 이유", stories: shared }) : risen), ...told({ title: "한 종목의 이유", stories: single }), ...fallen],
    restTitle: "이유가 아직 없는 테마",
    rest: shared.length > 0 ? rising.filter((theme) => theme.stocks.length > 0 && !theme.stocks.some((stock) => known.has(stock.code))).slice(0, REST_LIMIT) : [],
  };
}
