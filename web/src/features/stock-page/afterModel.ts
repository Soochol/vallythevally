import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { CompanyFiling } from "../../api/generated/CompanyFiling";
import type { KstDate } from "../../api/generated/KstDate";
import type { StockFact } from "../../api/generated/StockFact";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import type { StockStoryQuestion } from "../../api/generated/StockStoryQuestion";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { type Announcement, yearEarlierText } from "./sceneModel";
import { dayName } from "./stockPageModel";

export type AfterKind = "실적" | "공시" | "뉴스";

export interface AfterItem {
  readonly id: string;
  readonly date: KstDate;
  readonly kind: AfterKind;
  readonly text: string;
  readonly note: string;
  readonly receiptNo: string | null;
}

export interface AfterSpan {
  readonly from: KstDate;
  readonly until: KstDate | null;
}

const EARNINGS_FILING = "잠정실적 발표";
const ONLY_A_PRICE_MOVE = /급등|급락|강세|약세|상승|하락|반등|폭등|폭락|상한가|하한가|신고가|신저가|매수세|매도세/;
const WHOLE_THEME = /테마동향/;
const ORDER: Readonly<Record<AfterKind, number>> = { 실적: 0, 공시: 1, 뉴스: 2 };

const within = ({ from, until }: AfterSpan, date: KstDate): boolean => date > from && (until === null || date <= until);

const profitText = ({ quarter, value }: Announcement): string => `${quarter}분기 영업이익 ${formatSignedWon(value)}`;

function earningsAfter(span: AfterSpan, announcements: readonly Announcement[]): readonly AfterItem[] {
  return announcements.filter(({ date }) => within(span, date)).map((one) => ({ id: `실적 ${one.year} ${one.quarter}`, date: one.date, kind: "실적", text: profitText(one), note: yearEarlierText(one), receiptNo: null }));
}

function newsAfter(span: AfterSpan, name: string, days: readonly MoveReasonHistoryDay[]): readonly AfterItem[] {
  const found = new Map<string, AfterItem>();
  for (const day of days.toReversed()) {
    for (const { detail } of day.moves.flatMap(({ reasons }) => reasons)) {
      if (detail.kind !== "news" || detail.press.endsWith("공시") || WHOLE_THEME.test(detail.title)) continue;
      const date = detail.articleDate ?? day.date;
      if (!within(span, date) || ONLY_A_PRICE_MOVE.test(detail.reason) || detail.reason.includes(name) || found.has(detail.reason)) continue;
      found.set(detail.reason, { id: `뉴스 ${detail.reason}`, date, kind: "뉴스", text: detail.reason, note: detail.press, receiptNo: null });
    }
  }
  return [...found.values()];
}

const filingNote = ({ isSubsidiary, isCorrection }: CompanyFiling): string => [...(isSubsidiary ? ["자회사"] : []), ...(isCorrection ? ["정정"] : [])].join(" · ");

export function happenedAfter(span: AfterSpan, name: string, announcements: readonly Announcement[], figures: CompanyFiguresPage | undefined, facts: readonly StockFact[], days: readonly MoveReasonHistoryDay[]): readonly AfterItem[] {
  const earnings = earningsAfter(span, announcements);
  const read = new Map(facts.map((fact) => [fact.receiptNo, fact]));
  const filings = (figures?.filings ?? [])
    .filter((filing) => within(span, filing.date) && read.get(filing.receiptNo)?.weight !== "routine" && !(filing.name === EARNINGS_FILING && earnings.some(({ date }) => date === filing.date)))
    .map((filing): AfterItem => ({ id: filing.receiptNo, date: filing.date, kind: "공시", text: read.get(filing.receiptNo)?.line ?? filing.name, note: filingNote(filing), receiptNo: filing.receiptNo }));
  const told = filings.filter((one, at) => filings.findIndex((other) => other.date === one.date && other.text === one.text && other.note === one.note) === at);
  return [...earnings, ...told, ...newsAfter(span, name, days)].toSorted((a, b) => b.date.localeCompare(a.date) || ORDER[a.kind] - ORDER[b.kind]);
}

const MOST_CHANGES = 3;

export function changedSince(span: AfterSpan, announcements: readonly Announcement[], facts: readonly StockFact[]): readonly string[] {
  const earnings = earningsAfter(span, announcements).map(({ date, text }) => ({ date, text }));
  const told = facts.filter(({ date, weight }) => weight === "rewrite" && within(span, date)).map(({ date, line }) => ({ date, text: line }));
  const lines = [...earnings, ...told].toSorted((a, b) => b.date.localeCompare(a.date)).map(({ date, text }) => `${dayName(date)} ${text}`);
  return [...new Set(lines)].slice(0, MOST_CHANGES);
}

const ASKS_PROFIT = /([1-4])분기.*(?:이익|실적)/;

function askedQuarter(title: string): number | null {
  const found = ASKS_PROFIT.exec(title)?.[1];
  return found === undefined ? null : Number(found);
}

export interface Answer {
  readonly date: KstDate;
  readonly text: string;
}

export function answerOf({ title, answeredBy }: StockStoryQuestion, span: AfterSpan, announcements: readonly Announcement[]): Answer | null {
  const quarter = answeredBy?.quarter ?? askedQuarter(title);
  const found = announcements.find((one) => one.quarter === quarter && (answeredBy === null || one.year === answeredBy.year) && within(span, one.date));
  return found === undefined ? null : { date: found.date, text: profitText(found) };
}

const UNDATED = "날짜 미정";
const DAY = /(\d{4})(?:년\s*|-)(\d{1,2})(?:월\s*|-)(\d{1,2})/;
const MONTH = /(\d{4})년\s*(\d{1,2})월/;
const YEAR = /(\d{4})년/;
const OPEN_ENDED = /이후|부터/;
const two = (value: string): string => value.padStart(2, "0");

function lastDayOf(when: string): KstDate | null {
  if (OPEN_ENDED.test(when)) return null;
  const day = DAY.exec(when);
  if (day !== null) return `${day[1]!}-${two(day[2]!)}-${two(day[3]!)}`;
  const month = MONTH.exec(when);
  if (month !== null) return `${month[1]!}-${two(month[2]!)}-31`;
  const year = YEAR.exec(when);
  return year === null ? null : `${year[1]!}-12-31`;
}

export function whenText({ title, when, due, answeredBy }: StockStoryQuestion, { from }: AfterSpan, announcements: readonly Announcement[], today: KstDate): string {
  const last = due ?? lastDayOf(when);
  if (last !== null && last < today) return `${when}, 예정일이 지났습니다`;
  const quarter = answeredBy?.quarter ?? askedQuarter(title);
  const before = when === UNDATED ? announcements.findLast((one) => one.quarter === quarter && one.date <= from) : undefined;
  return before === undefined ? when : `1년 전에는 ${dayName(before.date)}에 발표`;
}
