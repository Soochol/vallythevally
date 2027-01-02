import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { StockStoryScene } from "../../api/generated/StockStoryScene";
import { formatPercent, formatSignedVolume, MINUS } from "../../lib/format";
import { MARKET_LABEL } from "../../lib/symbol";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { returnsOn } from "./marketModel";
import { type DayClose, dayName, quarterName, type QuarterValue, storyDirection } from "./stockPageModel";
import type { InvestorYear } from "./useStockPageData";

export type SceneSpan = "year" | "five-years";

export const SCENE_SPANS: readonly { readonly value: SceneSpan; readonly label: string }[] = [
  { value: "year", label: "1년" },
  { value: "five-years", label: "5년" },
];

export interface Scene {
  readonly text: StockStoryScene;
  readonly base: number;
  readonly from: number;
  readonly to: number;
  readonly rate: number;
}

export interface SceneWindow {
  readonly days: readonly DayClose[];
  readonly scenes: readonly Scene[];
}

export function sceneWindow(days: readonly DayClose[], texts: readonly StockStoryScene[], until: KstDate): SceneWindow | null {
  const opening = texts[0];
  if (opening === undefined) return null;
  const shown = days.filter(({ date }) => date >= opening.from && date <= until);
  const starts = texts.map(({ from }) => shown.findIndex(({ date }) => date >= from));
  if (starts.some((start, index) => start === -1 || (index > 0 && start <= starts[index - 1]!))) return null;
  const scenes = texts.map((text, index): Scene => {
    const from = starts[index]!;
    const base = Math.max(0, from - 1);
    const to = (starts[index + 1] ?? shown.length) - 1;
    return { text, base, from, to, rate: (shown[to]!.close / shown[base]!.close - 1) * 100 };
  });
  return shown.length < 2 ? null : { days: shown, scenes };
}

export function quartersKnownOn(date: KstDate, profits: readonly QuarterValue[], figures: CompanyFiguresPage | undefined): readonly QuarterValue[] {
  const later = figures?.quarters.filter(({ disclosedAt }) => disclosedAt !== null && disclosedAt > date) ?? [];
  return profits.filter(({ year, quarter }) => !later.some((figure) => figure.year === year && figure.quarter === quarter));
}

export interface QuarterSpan {
  readonly year: number;
  readonly quarter: number;
  readonly from: number;
  readonly to: number;
  readonly value: number | null;
}

const sameQuarter = (a: Pick<QuarterValue, "year" | "quarter">, b: Pick<QuarterValue, "year" | "quarter">): boolean => a.year === b.year && a.quarter === b.quarter;

export function quarterSpans(days: readonly DayClose[], profits: readonly QuarterValue[]): readonly QuarterSpan[] {
  const spans: { year: number; quarter: number; from: number; to: number }[] = [];
  for (const [index, { date }] of days.entries()) {
    const at = { year: Number(date.slice(0, 4)), quarter: Math.ceil(Number(date.slice(5, 7)) / 3) };
    const open = spans.at(-1);
    if (open !== undefined && sameQuarter(open, at)) open.to = index;
    else spans.push({ ...at, from: index, to: index });
  }
  return spans.map((span) => ({ ...span, value: profits.find((profit) => sameQuarter(profit, span))?.value ?? null }));
}

const MOSTLY_COVERED_DAYS = 30;

const coveredDays = (span: QuarterSpan, scene: Scene): number => Math.min(span.to, scene.to) - Math.max(span.from, scene.from) + 1;

export function quartersOf(scene: Scene, spans: readonly QuarterSpan[]): readonly QuarterSpan[] {
  const long = spans.filter((span) => coveredDays(span, scene) >= MOSTLY_COVERED_DAYS);
  return long.length > 0 ? long : spans.toSorted((a, b) => coveredDays(b, scene) - coveredDays(a, scene)).slice(0, 1);
}

export interface Measured {
  readonly value: string;
  readonly note: string;
}

export function sceneProfit(quarters: readonly QuarterSpan[], profits: readonly QuarterValue[]): Measured | null {
  const reported = quarters.flatMap(({ year, quarter, value }) => (value === null ? [] : [{ year, quarter, value }]));
  const [first, last] = [reported[0], reported.at(-1)];
  if (first === undefined || last === undefined) {
    const opening = quarters[0];
    const latest = opening === undefined ? undefined : profits.findLast(({ year, quarter }) => year < opening.year || (year === opening.year && quarter < opening.quarter));
    return latest === undefined ? null : { value: formatSignedWon(latest.value), note: `${quarterName(latest)}, 그때까지 나온 마지막 실적` };
  }
  if (!sameQuarter(first, last)) return { value: `${formatSignedWon(first.value)} → ${formatSignedWon(last.value)}`, note: `${quarterName(first)}와 ${quarterName(last)}` };
  const before = profits.find(({ year, quarter }) => year === last.year - 1 && quarter === last.quarter);
  return { value: formatSignedWon(last.value), note: [quarterName(last), ...(before === undefined ? [] : [`1년 전 ${formatSignedWon(before.value)}`])].join(", ") };
}

const MILLION = 1e6;

const oldestDay = (investors: InvestorYear): KstDate => investors.days.reduce((found, { day }) => (day < found ? day : found), "9999-12-31");

const foreignSum = (from: KstDate, to: KstDate, investors: InvestorYear): number =>
  investors.days.reduce((sum, { day, foreign }) => (day > from && day <= to ? sum + (foreign ?? 0) : sum), 0);

const foreignSize = (net: number, unit: InvestorYear["unit"]): string => (unit === "amount" ? formatSignedWon(net * MILLION) : `${formatSignedVolume(net)}주`);

function foreignNet(from: KstDate, to: KstDate, investors: InvestorYear | undefined): string | null {
  if (investors === undefined || oldestDay(investors) > to) return null;
  const oldest = oldestDay(investors);
  const net = foreignSum(from, to, investors);
  const since = oldest > from ? `${dayName(oldest)}부터 ` : "";
  return net === 0 ? null : `외국인 ${since}${foreignSize(net, investors.unit).replace(MINUS, "")} ${net > 0 ? "순매수" : "순매도"}`;
}

export function foreignNetOf({ days }: SceneWindow, scene: Scene, investors: InvestorYear | undefined): { readonly value: number; readonly text: string } | null {
  const [from, to] = [days[scene.base]!.date, days[scene.to]!.date];
  if (investors === undefined || oldestDay(investors) > from) return null;
  const net = foreignSum(from, to, investors);
  const size = foreignSize(net, investors.unit);
  return { value: net, text: net > 0 ? `+${size.replace("+", "")}` : size };
}

const shortDate = (date: KstDate, span: SceneSpan): string =>
  span === "year" ? `${Number(date.slice(5, 7))}.${Number(date.slice(8, 10))}` : `${date.slice(2, 4)}.${Number(date.slice(5, 7))}`;

export const scenePeriodShort = ({ days }: SceneWindow, scene: Scene, span: SceneSpan): string =>
  `${shortDate(days[scene.from]!.date, span)}–${shortDate(days[scene.to]!.date, span)}`;

export function scenePriceNote({ days }: SceneWindow, scene: Scene, market: Market, index: readonly DayClose[] | undefined, investors: InvestorYear | undefined): string {
  const [from, to] = [days[scene.base]!.date, days[scene.to]!.date];
  const indexRate = index === undefined ? undefined : returnsOn([from, to], index)?.at(-1);
  return [indexRate === undefined ? null : `${MARKET_LABEL[market]} ${formatPercent(indexRate)}`, foreignNet(from, to, investors)].filter((part) => part !== null).join(", ");
}

const monthName = (date: KstDate): string => `${Number(date.slice(0, 4))}년 ${Number(date.slice(5, 7))}월`;

export function scenePeriod({ days }: SceneWindow, scene: Scene, span: SceneSpan): string {
  const nameOf = span === "year" ? dayName : monthName;
  const [from, to] = [nameOf(days[scene.from]!.date), nameOf(days[scene.to]!.date)];
  return from === to ? from : `${from}부터 ${to}까지`;
}

export interface PriceSince {
  readonly days: readonly DayClose[];
  readonly rate: number;
  readonly note: string;
}

const SHORTEST_SINCE = 10;

export function priceSince(year: readonly DayClose[], type: string): PriceSince | null {
  const last = year.at(-1);
  if (last === undefined || year.length < 2) return null;
  const tone = storyDirection(type);
  const closes = year.map(({ close }) => close);
  const turn = tone === "flat" ? 0 : closes.indexOf(tone === "down" ? Math.max(...closes) : Math.min(...closes));
  const start = year.length - turn < SHORTEST_SINCE ? 0 : turn;
  const days = year.slice(start);
  const named = start === 0 || tone === "flat" ? "" : tone === "down" ? "최근 1년 종가가 가장 높던 " : "최근 1년 종가가 가장 낮던 ";
  return { days, rate: (last.close / days[0]!.close - 1) * 100, note: `${named}${dayName(days[0]!.date)}부터` };
}

export function profitChange(quarters: readonly QuarterValue[]): Measured | null {
  const last = quarters.at(-1);
  const before = last === undefined ? undefined : quarters.find(({ year, quarter }) => year === last.year - 1 && quarter === last.quarter);
  if (last === undefined || before === undefined) return null;
  const note = `${quarterName(last)} 영업이익, 1년 전과 비교`;
  if (before.value <= 0 || last.value <= 0) return { value: last.value > 0 ? "흑자로 바뀜" : before.value > 0 ? "적자로 바뀜" : "적자 이어짐", note };
  const times = last.value / before.value;
  const percent = Math.round((times - 1) * 100);
  return { value: times >= 2 ? `${times.toFixed(1)}배` : `${percent > 0 ? "+" : percent < 0 ? MINUS : ""}${Math.abs(percent)}%`, note };
}
