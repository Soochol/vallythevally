import { subject } from "../../../lib/josa";

export const BACKTEST_MINUTE_PERIODS = ["1m", "3m", "5m", "10m", "15m", "30m", "60m"] as const;
export type BacktestMinutePeriod = (typeof BACKTEST_MINUTE_PERIODS)[number];

export const isBacktestMinutePeriod = (period: string): period is BacktestMinutePeriod =>
  (BACKTEST_MINUTE_PERIODS as readonly string[]).includes(period);

export const MAX_STOCKS = 20;
export const MAX_DAYS = 365;
export const PAGE_BARS = 1000;
const TRADING_DAYS_PER_YEAR = 245;
const SESSION_MINUTES = 390;
const DAY_MS = 86_400_000;
const KST_MS = 9 * 3_600_000;

export interface MinuteRange {
  readonly from: string;
  readonly to: string;
}

export interface MinutePlan {
  readonly period: BacktestMinutePeriod;
  readonly codes: readonly string[];
  readonly range: MinuteRange;
  readonly problems: readonly string[];
  readonly pagesPerStock: number;
  readonly pages: number;
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const dateOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

export function kstToday(nowMs: number): string {
  return dateOf(Math.floor((nowMs + KST_MS) / DAY_MS));
}

export function kstStartSeconds(date: string): number {
  return dayNumber(date) * 86_400 - 9 * 3_600;
}

export function parseCodes(text: string): string[] {
  const seen = new Set<string>();
  for (const word of text.toUpperCase().split(/[\s,]+/)) if (word) seen.add(word);
  return [...seen];
}

export function minuteOf(period: BacktestMinutePeriod): number {
  return Number(period.slice(0, -1));
}

export function planMinute(period: string, codes: readonly string[], start: string | null, end: string | null, today: string): MinutePlan | null {
  if (!isBacktestMinutePeriod(period)) return null;
  const oldest = dateOf(dayNumber(today) - MAX_DAYS);
  const to = end !== null && end < today ? end : today;
  const from = start ?? dateOf(dayNumber(to) - MAX_DAYS);
  const problems: string[] = [];
  if (codes.length === 0) problems.push("종목을 하나 이상 적으세요.");
  if (codes.length > MAX_STOCKS) problems.push(`종목은 ${MAX_STOCKS}개까지입니다. 지금 ${codes.length}개입니다.`);
  const wrong = codes.filter((c) => !/^[0-9A-Z]{6}$/.test(c));
  if (wrong.length > 0) problems.push(`종목코드는 여섯 자리입니다: ${wrong.join(", ")}`);
  if (from < oldest) problems.push(`분봉은 오늘부터 1년 전(${oldest})까지만 받을 수 있습니다. strategy의 start를 ${oldest} 이후로 고치세요.`);
  if (from > to) problems.push(`시작일 ${subject(from)} 끝날 ${to}보다 뒤입니다.`);
  else if (dayNumber(to) - dayNumber(from) > MAX_DAYS) problems.push(`기간은 1년(${MAX_DAYS}일)까지입니다. 지금 ${dayNumber(to) - dayNumber(from)}일입니다.`);
  const days = Math.max(0, dayNumber(to) - dayNumber(from) + 1);
  const bars = Math.ceil(SESSION_MINUTES / minuteOf(period)) * Math.ceil((days * TRADING_DAYS_PER_YEAR) / 365);
  const pagesPerStock = Math.max(1, Math.ceil(bars / PAGE_BARS));
  return { period, codes, range: { from, to }, problems, pagesPerStock, pages: pagesPerStock * codes.length };
}

const MINUTE_CODES_KEY = "vally.backtest.minuteCodes";

export function readMinuteCodes(): string {
  try {
    return window.localStorage.getItem(MINUTE_CODES_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeMinuteCodes(text: string): void {
  try {
    window.localStorage.setItem(MINUTE_CODES_KEY, text);
  } catch {
    return;
  }
}
