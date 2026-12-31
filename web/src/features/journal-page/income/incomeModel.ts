import type { TradingBalance } from "../../../api/generated/TradingBalance";
import type { RealizedDaySale } from "../../../api/realizedSales";
import { addDays } from "../../../journal/historyPlan";
import type { DayRange } from "../../../journal/realizedSales";
import { dayOfWeek, FEE_RATE, formatUtcMsToDay, mondayOf, parseDayUtcMs, sellTaxRateOn } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { openSales, saleKey, salePnl } from "../realizedTrades";

export type IncomeGrain = "day" | "week" | "month" | "year";

export interface IncomePeriod {
  readonly grain: IncomeGrain;
  readonly year: number;
  readonly month: number;
  readonly picked: DayRange | null;
}

export interface IncomeSums {
  readonly buy: number;
  readonly sell: number;
  readonly cost: number;
  readonly pnl: number;
}

export interface IncomeDay extends IncomeSums {
  readonly day: string;
  readonly count: number;
  readonly costEstimated: boolean;
}

export interface IncomeUnit extends IncomeSums {
  readonly key: string;
  readonly start: string;
  readonly end: string;
  readonly count: number;
  readonly costEstimated: boolean;
  readonly dailyPnl: readonly number[];
  readonly heldName: string | null;
}

export interface UnitLabel {
  readonly group: string;
  readonly groupText: string;
  readonly main: string;
  readonly note: string;
  readonly axis: string;
  readonly full: string;
}

export interface PeriodPreset {
  readonly name: string;
  readonly range: DayRange;
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"] as const;
const PRESET_MONTHS = [
  ["1개월", 1],
  ["3개월", 3],
  ["6개월", 6],
  ["1년", 12],
  ["2년", 24],
] as const;
const DEMO_YEARS_BACK = 2;
const DEMO_THIN_DAYS = 10;
const NO_SUMS: IncomeSums = { buy: 0, sell: 0, cost: 0, pnl: 0 };

const yearOf = (day: string): number => Number(day.slice(0, 4));
const monthOf = (day: string): number => Number(day.slice(5, 7));
const dateOf = (day: string): number => Number(day.slice(8, 10));
const monthFirst = (year: number, month: number): string => formatUtcMsToDay(Date.UTC(year, month - 1, 1));
const monthLast = (year: number, month: number): string => formatUtcMsToDay(Date.UTC(year, month, 0));
const earlier = (left: string, right: string): string => (left < right ? left : right);
const later = (left: string, right: string): string => (left > right ? left : right);

export const monthRange = (year: number, month: number, first: string, today: string): DayRange => [
  later(monthFirst(year, month), first),
  earlier(monthLast(year, month), today),
];

export const OLDEST_PICKABLE_DAY = "2000-01-01";

export const firstDemoDay = (today: string): string => `${yearOf(today) - DEMO_YEARS_BACK}-01-01`;

export const openingIncomePeriod = (today: string): IncomePeriod => ({ grain: "day", year: yearOf(today), month: monthOf(today), picked: null });

export const demoIncomePeriod = (today: string): IncomePeriod => {
  const opening = openingIncomePeriod(today);
  return dateOf(today) > DEMO_THIN_DAYS ? opening : { ...opening, picked: recentMonths(1, OLDEST_PICKABLE_DAY, today) };
};

export function incomeRange({ grain, year, month, picked }: IncomePeriod, first: string, today: string): DayRange {
  if (picked !== null) return picked;
  if (grain === "day") return monthRange(year, month, first, today);
  if (grain === "year") return [later(`${yearOf(today) - 1}-01-01`, first), today];
  return [later(`${year}-01-01`, first), earlier(`${year}-12-31`, today)];
}

export type Coverage = "whole" | "part" | "none";

export const cutText = (from: string, today: string): string => `체결은 ${rangeText([from, from], today)}부터 있습니다`;

export const coverageFrom = (first: string, [from, to]: DayRange): Coverage => (from >= first ? "whole" : to >= first ? "part" : "none");

export const daysIn = ([from, to]: DayRange): number => Math.round((parseDayUtcMs(to) - parseDayUtcMs(from)) / 864e5) + 1;

export const reachesToday = (range: DayRange, today: string): boolean => range[1] >= today;

export const yearRange = (year: number, first: string, today: string): DayRange => [later(`${year}-01-01`, first), earlier(`${year}-12-31`, today)];

export const isWholeYear = ([from, to]: DayRange, today: string): boolean =>
  from.endsWith("-01-01") && yearOf(from) === yearOf(to) && (to.endsWith("-12-31") || to === today);

export const isWholeMonth = ([from, to]: DayRange, today: string): boolean =>
  dateOf(from) === 1 && from.slice(0, 7) === to.slice(0, 7) && (to === monthLast(yearOf(from), monthOf(from)) || to === today);

function shiftedMonth(range: DayRange, dir: -1 | 1, first: string, today: string): DayRange | null | "not-month" {
  if (!isWholeMonth(range, today)) return "not-month";
  const start = monthFirst(yearOf(range[0]), monthOf(range[0]) + dir);
  const next = monthRange(yearOf(start), monthOf(start), first, today);
  return next[0] > next[1] ? null : next;
}

export function steppedRange(range: DayRange, dir: -1 | 1, first: string, today: string): DayRange | null {
  const month = shiftedMonth(range, dir, first, today);
  if (month !== "not-month") return month;
  if (isWholeYear(range, today)) {
    const next = yearRange(yearOf(range[0]) + dir, first, today);
    return next[0] > next[1] ? null : next;
  }
  const span = daysIn(range) * dir;
  const from = addDays(range[0], span);
  const to = addDays(range[1], span);
  return to < first || from > today ? null : [later(from, first), earlier(to, today)];
}

export function steppedIncome(period: IncomePeriod, dir: -1 | 1, first: string, today: string): IncomePeriod | null {
  if (period.picked !== null) {
    const picked = steppedRange(period.picked, dir, first, today);
    return picked === null ? null : { ...period, picked };
  }
  if (period.grain === "year") return null;
  const start = period.grain === "day" ? monthFirst(period.year, period.month + dir) : `${period.year + dir}-01-01`;
  const next = { ...period, year: yearOf(start), month: period.grain === "day" ? monthOf(start) : period.month };
  const [from, to] = incomeRange(next, first, today);
  return from > to ? null : next;
}

function monthsBefore(day: string, months: number): string {
  const year = yearOf(day);
  const month = monthOf(day) - months;
  return earlier(formatUtcMsToDay(Date.UTC(year, month - 1, Math.min(dateOf(day), dateOf(monthLast(year, month))))), day);
}

export const periodPresets = (first: string, today: string): readonly PeriodPreset[] =>
  [
    { name: "1주", range: [addDays(today, -6), today] as const },
    ...PRESET_MONTHS.map(([name, months]) => ({ name, range: [addDays(monthsBefore(today, months), 1), today] as const })),
  ].filter(({ range }) => range[0] >= first);

const dotted = (day: string, withYear: boolean): string => `${withYear ? `${yearOf(day)}.` : ""}${monthOf(day)}.${dateOf(day)}`;

export function rangeText([from, to]: DayRange, today: string): string {
  const thisYear = yearOf(today);
  const withYear = yearOf(from) !== thisYear || yearOf(to) !== thisYear;
  if (from === to) return dotted(from, withYear);
  return `${dotted(from, withYear)} – ${dotted(to, yearOf(from) !== yearOf(to))}`;
}

export const recentMonths = (months: number, first: string, today: string): DayRange => [later(addDays(monthsBefore(today, months), 1), first), today];

export function pickedRangeText(range: DayRange, first: string, today: string): string {
  const preset = periodPresets(first, today).find((each) => each.range[0] === range[0] && each.range[1] === range[1]);
  if (preset !== undefined) return `최근 ${preset.name}`;
  if (isWholeMonth(range, today)) return `${yearOf(range[0])}년 ${monthOf(range[0])}월`;
  return isWholeYear(range, today) ? `${yearOf(range[0])}년` : rangeText(range, today);
}

export function incomePeriodText(period: IncomePeriod, today: string): string {
  if (period.picked !== null) return pickedRangeText(period.picked, OLDEST_PICKABLE_DAY, today);
  if (period.grain === "year") return `${yearOf(today) - 1}년 – ${yearOf(today)}년`;
  return period.grain === "day" ? `${period.year}년 ${period.month}월` : `${period.year}년`;
}

const plus = (left: IncomeSums, right: IncomeSums): IncomeSums => ({
  buy: left.buy + right.buy,
  sell: left.sell + right.sell,
  cost: left.cost + right.cost,
  pnl: left.pnl + right.pnl,
});

export const sumIncome = (rows: readonly IncomeSums[]): IncomeSums => rows.reduce(plus, NO_SUMS);

export function incomeDays(trades: readonly JournalTrade[], sales: readonly RealizedDaySale[]): readonly IncomeDay[] {
  const days = new Map<string, IncomeDay>();
  const add = (day: string, sums: IncomeSums, count: number, costEstimated: boolean) => {
    const prev = days.get(day);
    days.set(day, {
      day,
      ...plus(prev ?? NO_SUMS, sums),
      count: (prev?.count ?? 0) + count,
      costEstimated: costEstimated || prev?.costEstimated === true,
    });
  };
  for (const sale of sales) add(sale.day, { buy: sale.buyAmt, sell: sale.sellAmt, cost: sale.fee + sale.tax, pnl: salePnl(sale, true) }, 0, false);
  for (const sale of openSales(trades, sales)) add(sale.day, NO_SUMS, 1, false);
  const answered = new Set(sales.map((sale) => saleKey(sale.day, sale.code)));
  for (const trade of trades) {
    add(trade.exitDay, NO_SUMS, 1, false);
    for (const fill of trade.sells) {
      if (answered.has(saleKey(fill.day, trade.code))) continue;
      const sell = fill.price * fill.qty;
      const buy = trade.avgBuy * fill.qty;
      const cost = trade.sellAmt > 0 ? trade.cost * (sell / trade.sellAmt) : 0;
      add(fill.day, { buy, sell, cost, pnl: sell - buy - cost }, 0, trade.costEstimated);
    }
  }
  return [...days.values()].sort((left, right) => left.day.localeCompare(right.day));
}

function unitSpan(day: string, grain: IncomeGrain): DayRange {
  if (grain === "day") return [day, day];
  if (grain === "week") {
    const monday = mondayOf(day);
    return [monday, addDays(monday, 4)];
  }
  if (grain === "month") return [monthFirst(yearOf(day), monthOf(day)), monthLast(yearOf(day), monthOf(day))];
  return [`${yearOf(day)}-01-01`, `${yearOf(day)}-12-31`];
}

export function incomeUnits(days: readonly IncomeDay[], grain: IncomeGrain, range: DayRange): readonly IncomeUnit[] {
  const units = new Map<string, IncomeUnit>();
  for (const entry of days) {
    if (entry.day < range[0] || entry.day > range[1]) continue;
    const [start, end] = unitSpan(entry.day, grain);
    const prev = units.get(start);
    units.set(start, {
      key: start,
      start,
      end,
      ...plus(prev ?? NO_SUMS, entry),
      count: (prev?.count ?? 0) + entry.count,
      costEstimated: entry.costEstimated || prev?.costEstimated === true,
      dailyPnl: [...(prev?.dailyPnl ?? []), entry.pnl],
      heldName: null,
    });
  }
  return [...units.values()];
}

export function heldUnits(balance: Pick<TradingBalance, "holdings" | "creditHoldings"> | null, today: string): readonly IncomeUnit[] {
  const held = new Map<string, { readonly name: string; readonly buy: number; readonly value: number }>();
  for (const { code, name, quantity, averagePrice, currentPrice } of [...(balance?.holdings ?? []), ...(balance?.creditHoldings ?? [])]) {
    if (quantity <= 0) continue;
    const prev = held.get(code);
    held.set(code, { name, buy: (prev?.buy ?? 0) + averagePrice * quantity, value: (prev?.value ?? 0) + currentPrice * quantity });
  }
  return [...held].map(([code, { name, buy, value }]) => {
    const cost = Math.floor((buy + value) * FEE_RATE) + Math.floor(value * sellTaxRateOn(today));
    const pnl = value - buy - cost;
    return { key: `held:${code}`, start: today, end: today, buy, sell: value, cost, pnl, count: 0, costEstimated: true, dailyPnl: [pnl], heldName: name };
  });
}

export const mergedHeld = (held: readonly IncomeUnit[]): readonly IncomeUnit[] => {
  const [first] = held;
  if (first === undefined) return [];
  const sums = sumIncome(held);
  return [{ ...first, key: "held", ...sums, dailyPnl: [sums.pnl], heldName: held.length === 1 ? first.heldName : `${held.length}종목` }];
};

const weekIndex = (monday: string): string => `${Math.ceil(dateOf(monday) / 7)}주`;

const spanText = (from: string, to: string, baseMonth: number): string => {
  const head = `${monthOf(from) === baseMonth ? "" : `${monthOf(from)}월 `}${dateOf(from)}`;
  return from === to ? `${head}일` : `${head} – ${monthOf(to) === monthOf(from) ? "" : `${monthOf(to)}월 `}${dateOf(to)}일`;
};

function partText({ start, end }: IncomeUnit, picked: DayRange, today: string, withMonth: boolean): string {
  const from = later(start, picked[0]);
  const to = earlier(end, picked[1]);
  const text = (day: string) => `${withMonth ? `${monthOf(day)}월 ` : ""}${dateOf(day)}일`;
  const cutHead = from !== start;
  const cutTail = to !== end && to < today;
  if (cutHead && cutTail) return `${text(from)} – ${text(to)}`;
  if (cutHead) return `${text(from)}부터`;
  return cutTail ? `${text(to)}까지` : "";
}

export function unitLabel(unit: IncomeUnit, { grain, year: shownYear, picked }: IncomePeriod, today: string): UnitLabel {
  if (unit.heldName !== null) return { group: "held", groupText: "보유", main: unit.heldName, note: "", axis: "보유", full: `${unit.heldName} 보유 중` };
  const { start, end } = unit;
  const baseYear = picked === null && grain !== "year" ? shownYear : yearOf(today);
  const year = yearOf(start);
  const month = monthOf(start);
  const shortYear = (day: string) => (yearOf(day) === baseYear ? "" : `${String(yearOf(day)).slice(2)}년 `);
  const longYear = year === baseYear ? "" : `${year}년 `;
  if (grain === "day") {
    const monday = mondayOf(start);
    const thisWeek = monday === mondayOf(today);
    const named = picked !== null || monday.slice(0, 7) !== start.slice(0, 7);
    const weekday = WEEKDAY[dayOfWeek(start)]!;
    return {
      group: monday,
      groupText: thisWeek ? "이번 주" : `${named ? `${shortYear(monday)}${monthOf(monday)}월 ` : ""}${weekIndex(monday)}`,
      main: `${dateOf(start)}일`,
      note: weekday,
      axis: `${month}.${dateOf(start)}`,
      full: `${longYear}${month}월 ${dateOf(start)}일 ${weekday}`,
    };
  }
  if (grain === "week") {
    const from = picked === null ? start : later(start, picked[0]);
    const to = picked === null ? end : later(from, picked[1] >= today ? end : earlier(end, picked[1]));
    return {
      group: start.slice(0, 7),
      groupText: `${shortYear(start)}${month}월`,
      main: start === mondayOf(today) ? "이번 주" : weekIndex(start),
      note: spanText(from, to, month),
      axis: `${month}.${dateOf(start)}`,
      full: `${longYear}${month}월 ${weekIndex(start)}`,
    };
  }
  if (grain === "month") {
    const quarter = Math.ceil(month / 3);
    const cut = picked === null ? "" : partText(unit, picked, today, false);
    return {
      group: `${year}-${quarter}`,
      groupText: `${shortYear(start)}${quarter}분기`,
      main: `${month}월`,
      note: cut === "" && start.slice(0, 7) === today.slice(0, 7) ? "이번 달" : cut,
      axis: `${month}월`,
      full: `${longYear}${month}월`,
    };
  }
  const cut = picked === null ? "" : partText(unit, picked, today, true);
  return { group: String(year), groupText: `${year}년`, main: "", note: cut === "" && year === yearOf(today) ? "올해" : cut, axis: `${year}년`, full: `${year}년` };
}

export function openedUnit(unit: IncomeUnit, period: IncomePeriod): IncomePeriod | null {
  if (unit.heldName !== null) return null;
  if (period.grain === "year") return { ...period, grain: "month", year: yearOf(unit.start), picked: null };
  if (period.grain === "month") return { grain: "day", year: yearOf(unit.start), month: monthOf(unit.start), picked: null };
  return null;
}

export type CalendarCell = { readonly day: string; readonly date: number; readonly disabled: boolean } | null;

export const dayText = (day: string): string => dotted(day, true);

export function parseDayText(text: string, first: string, today: string): string | null {
  const parts = text.match(/\d+/g) ?? [];
  const [whole = ""] = parts;
  const [year, month, date] = parts.length === 1 && (whole.length === 6 || whole.length === 8) ? [whole.slice(0, -4), whole.slice(-4, -2), whole.slice(-2)] : parts;
  if (year === undefined || month === undefined || date === undefined || parts.length > 3) return null;
  const day = `${year.length === 2 ? `20${year}` : year}-${month.padStart(2, "0")}-${date.padStart(2, "0")}`;
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(time) || formatUtcMsToDay(time) !== day || day < first || day > today ? null : day;
}

export const middleYear = ([from, to]: DayRange): number => yearOf(addDays(from, Math.floor((daysIn([from, to]) - 1) / 2)));

export function monthCells(year: number, month: number, first: string, today: string): readonly CalendarCell[] {
  const start = monthFirst(year, month);
  const pad = (dayOfWeek(start) + 6) % 7;
  const cells: CalendarCell[] = Array.from({ length: pad }, () => null);
  for (let date = 1; date <= dateOf(monthLast(year, month)); date += 1) {
    const day = addDays(start, date - 1);
    cells.push({ day, date, disabled: day < first || day > today });
  }
  return cells;
}
