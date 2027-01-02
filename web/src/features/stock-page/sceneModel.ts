import type { CompanyFigures } from "../../api/generated/CompanyFigures";
import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { StockStoryScene } from "../../api/generated/StockStoryScene";
import { formatPercent, formatSignedVolume, MINUS } from "../../lib/format";
import { MARKET_LABEL } from "../../lib/symbol";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { returnsOn } from "./marketModel";
import { restated, yearEarlier } from "./restatedModel";
import { datedName, type DayClose, dayName, quarterName, type QuarterValue } from "./stockPageModel";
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

const reportedOn = ({ announcedAt, disclosedAt }: CompanyFigures): KstDate | null => announcedAt ?? disclosedAt;

const sameQuarter = (a: Pick<QuarterValue, "year" | "quarter">, b: { readonly year: number; readonly quarter: number | null }): boolean => a.year === b.year && a.quarter === b.quarter;

export function withAnnounced(profits: readonly QuarterValue[], figures: CompanyFiguresPage | undefined): readonly QuarterValue[] {
  const added = figures?.announcedProfits.filter((one) => !profits.some((known) => sameQuarter(known, one))) ?? [];
  return [...profits, ...added.map(({ year, quarter, operatingProfit }) => ({ year, quarter, value: operatingProfit }))].toSorted((a, b) => a.year - b.year || a.quarter - b.quarter);
}

function announcedDay(profit: QuarterValue, figures: CompanyFiguresPage | undefined): KstDate | null {
  const figure = figures?.quarters.find((one) => sameQuarter(profit, one));
  const reported = figure === undefined ? null : reportedOn(figure);
  return reported ?? figures?.announcedProfits.find((one) => sameQuarter(profit, one))?.announcedAt ?? null;
}

export const quartersKnownOn = (date: KstDate, profits: readonly QuarterValue[], figures: CompanyFiguresPage | undefined): readonly QuarterValue[] => profits.filter((profit) => (announcedDay(profit, figures) ?? date) <= date);

export interface Announcement extends QuarterValue {
  readonly date: KstDate;
  readonly before: QuarterValue | null;
}

export interface PlacedAnnouncement extends Announcement {
  readonly at: number;
}

const LAST_QUARTER = 4;

export function announcementsOf(profits: readonly QuarterValue[], figures: CompanyFiguresPage | undefined): readonly Announcement[] {
  const corrected = restated(profits, "operating_income", figures);
  return profits
    .flatMap((profit) => {
      const date = announcedDay(profit, figures);
      const told = profit.quarter === LAST_QUARTER ? corrected.find((one) => sameQuarter(one, profit)) : profit;
      return date === null || told === undefined ? [] : [{ ...told, date, before: yearEarlier(corrected, told) }];
    })
    .toSorted((a, b) => a.date.localeCompare(b.date) || a.year - b.year || a.quarter - b.quarter);
}

export function placeAnnouncements(days: readonly DayClose[], announcements: readonly Announcement[]): readonly PlacedAnnouncement[] {
  const opening = days[0]?.date ?? "";
  return announcements.flatMap((announcement) => {
    const at = announcement.date < opening ? -1 : days.findIndex(({ date }) => date >= announcement.date);
    return at === -1 ? [] : [{ ...announcement, at }];
  });
}

export const announcedIn = (scene: Scene, placed: readonly PlacedAnnouncement[]): readonly PlacedAnnouncement[] => placed.filter(({ at }) => at >= scene.from && at <= scene.to);

export interface Measured {
  readonly value: string;
  readonly note: string;
}

export const yearEarlierText = ({ before }: Announcement): string => (before === null ? "" : `1년 전 ${formatSignedWon(before.value)}${before.isRestated === true ? "(회사가 고쳐 적은 값)" : ""}`);

function extremeNote(announced: readonly Announcement[], first: Announcement, last: Announcement): string {
  const lowest = announced.reduce((found, one) => (one.value < found.value ? one : found));
  const highest = announced.reduce((found, one) => (one.value > found.value ? one : found));
  const ends = [first, last].map(({ value }) => formatSignedWon(value));
  const told = (one: Announcement) => !ends.includes(formatSignedWon(one.value));
  const nameOf = (one: Announcement) => `${quarterName(one)} ${formatSignedWon(one.value)}`;
  return told(lowest) ? `, 가장 적을 때는 ${nameOf(lowest)}` : told(highest) ? `, 가장 많을 때는 ${nameOf(highest)}` : "";
}

export function sceneProfit({ days }: SceneWindow, scene: Scene, announcements: readonly Announcement[]): Measured | null {
  if (announcements.length === 0) return null;
  const announced = announcedIn(scene, placeAnnouncements(days, announcements));
  const [first, last] = [announced[0], announced.at(-1)];
  if (first === undefined || last === undefined) {
    const opening = days[scene.from]!.date;
    const latest = announcements.findLast(({ date }) => date < opening);
    if (latest === undefined) return { value: "없음", note: "" };
    const day = latest.date.slice(0, 4) === opening.slice(0, 4) ? dayName(latest.date) : datedName(latest.date);
    return { value: "없음", note: `직전 실적은 ${day}에 나온 ${latest.quarter}분기 ${formatSignedWon(latest.value)}` };
  }
  if (first !== last) return { value: `${formatSignedWon(first.value)} → ${formatSignedWon(last.value)}`, note: `${quarterName(first)}부터 ${quarterName(last)}까지 ${announced.length}번 발표${extremeNote(announced, first, last)}` };
  return { value: formatSignedWon(last.value), note: [quarterName(last), `${dayName(last.date)} 발표`, yearEarlierText(last)].filter((text) => text !== "").join(", ") };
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
