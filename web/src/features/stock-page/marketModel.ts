import type { InvestorNetSharesDay } from "../../api/generated/InvestorNetSharesDay";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import { topic } from "../../lib/josa";
import { type DayClose, PRICE_RANGES, type PriceRangeId } from "./stockPageModel";

export const INDEX_CODE: Readonly<Record<Market, string>> = { kospi: "IDX:001", kosdaq: "IDX:101" };
export const COMPARE_RANGES = PRICE_RANGES.filter(({ id }) => id !== "2y");
export const BAND_RANGES = PRICE_RANGES.filter(({ id }) => id === "3m" || id === "6m" || id === "1y");

export const rangeName = (id: PriceRangeId): string => PRICE_RANGES.find((range) => range.id === id)!.label;

type Close = Pick<DayClose, "date" | "close">;

export function returnsOn(dates: readonly KstDate[], closes: readonly Close[]): readonly number[] | null {
  let next = 0;
  let shown = 0;
  let base = 0;
  const rates: number[] = [];
  for (const date of dates) {
    for (; next < closes.length && closes[next]!.date <= date; next += 1) shown = closes[next]!.close;
    if (shown <= 0) return null;
    if (rates.length === 0) base = shown;
    rates.push((shown / base - 1) * 100);
  }
  return rates.length < 2 ? null : rates;
}

export function averageReturns(dates: readonly KstDate[], members: readonly (readonly Close[])[]): { readonly rates: readonly number[]; readonly used: readonly number[] } | null {
  const found = members.flatMap((closes, index) => {
    const rates = returnsOn(dates, closes);
    return rates === null ? [] : [{ index, rates }];
  });
  if (found.length === 0) return null;
  return { rates: dates.map((_, day) => found.reduce((sum, { rates }) => sum + rates[day]!, 0) / found.length), used: found.map(({ index }) => index) };
}

const wentTo = (rate: number): string => (rate < 0 ? "내렸습니다" : "올랐습니다");
const sizeOf = (rate: number): string => `${Math.abs(rate).toFixed(1)}%`;

export const compareHeadline = (name: string, rate: number, period: string): string => `${period} ${topic(name)} ${sizeOf(rate)} ${wentTo(rate)}`;

export function compareLead(own: number, others: readonly { readonly name: string; readonly rate: number }[]): string {
  const plain = ({ name, rate }: { readonly name: string; readonly rate: number }) => `${topic(name)} ${sizeOf(rate)} ${wentTo(rate)}.`;
  const compared = others.filter(({ rate }) => Math.sign(rate) === Math.sign(own) && sizeOf(rate) !== sizeOf(own));
  const sizeWord = (rate: number) => (Math.abs(own) > Math.abs(rate) ? "많이" : "적게");
  const words = new Set(compared.map(({ rate }) => sizeWord(rate)));
  const sides = compared.length > 1 && words.size === 1 ? [`둘보다 ${[...words][0]}`] : compared.map(({ name, rate }) => `${name}보다는 ${sizeWord(rate)}`);
  return [...others.map(plain), ...(sides.length === 0 ? [] : [`${sides.join(", ")} ${wentTo(own)}.`])].join(" ");
}

export type InvestorKey = "individual" | "foreign" | "institution";

export const INVESTORS: readonly { readonly key: InvestorKey; readonly name: string }[] = [
  { key: "individual", name: "개인" },
  { key: "foreign", name: "외국인" },
  { key: "institution", name: "기관" },
];

export type InvestorNet = Pick<InvestorNetSharesDay, "day" | InvestorKey>;

export interface InvestorBands {
  readonly key: InvestorKey;
  readonly name: string;
  readonly nets: readonly number[];
  readonly total: number;
  readonly above: number;
  readonly boughtAt: number | null;
  readonly soldAt: number | null;
}

export interface PriceBands {
  readonly low: number;
  readonly size: number;
  readonly volumes: readonly number[];
  readonly volume: number;
  readonly investors: readonly InvestorBands[];
}

function spread(bands: number[], low: number, size: number, day: DayClose, amount: number): void {
  const width = day.high - day.low;
  const bandOf = (price: number) => Math.max(0, Math.min(bands.length - 1, Math.floor((price - low) / size)));
  if (width <= 0) {
    bands[bandOf(day.close)]! += amount;
    return;
  }
  for (let band = bandOf(day.low); band <= bandOf(day.high); band += 1) {
    const overlap = Math.min(day.high, low + (band + 1) * size) - Math.max(day.low, low + band * size);
    bands[band]! += (amount * Math.max(0, overlap)) / width;
  }
}

function shareAbove(day: DayClose, price: number): number {
  if (day.high <= day.low) return day.close > price ? 1 : 0;
  return Math.max(0, day.high - Math.max(day.low, price)) / (day.high - day.low);
}

const middleOf = (day: DayClose): number => (day.high + day.low + day.close) / 3;

export function priceBands(days: readonly DayClose[], nets: readonly InvestorNet[], unit: "amount" | "shares", count: number): PriceBands | null {
  const last = days.at(-1);
  if (last === undefined) return null;
  const low = Math.min(...days.map((day) => day.low));
  const size = (Math.max(...days.map((day) => day.high)) - low) / count;
  if (size <= 0) return null;
  const netByDay = new Map(nets.map((net) => [net.day, net]));
  const traded = days.flatMap((day) => {
    const net = netByDay.get(day.date);
    return net === undefined ? [] : [{ day, net }];
  });
  if (traded.length === 0) return null;
  const volumes = Array.from({ length: count }, () => 0);
  for (const day of days) spread(volumes, low, size, day, day.volume);
  const investors = INVESTORS.map(({ key, name }): InvestorBands => {
    const bands = Array.from({ length: count }, () => 0);
    let [total, above] = [0, 0];
    const averageOf = (sign: 1 | -1): number | null => {
      let [won, shares] = [0, 0];
      for (const { day, net } of traded) {
        const amount = net[key] * sign;
        if (amount <= 0) continue;
        won += unit === "amount" ? amount : amount * middleOf(day);
        shares += unit === "amount" ? amount / middleOf(day) : amount;
      }
      return shares === 0 ? null : won / shares;
    };
    for (const { day, net } of traded) {
      total += net[key];
      above += net[key] * shareAbove(day, last.close);
      spread(bands, low, size, day, net[key]);
    }
    return { key, name, nets: bands, total, above, boughtAt: averageOf(1), soldAt: averageOf(-1) };
  });
  return { low, size, volumes, volume: volumes.reduce((sum, volume) => sum + volume, 0), investors };
}

export function busiestBand({ nets, total }: InvestorBands): number {
  return nets.indexOf(total >= 0 ? Math.max(...nets) : Math.min(...nets));
}

const PRICE_DIGITS = 3;

export function roundedPrice(price: number): number {
  const unit = 10 ** Math.max(0, Math.ceil(Math.log10(Math.max(1, price))) - PRICE_DIGITS);
  return Math.round(price / unit) * unit;
}

const NICE_STEPS = [1, 2, 5, 10];
const MOST_TICKS = 7;

export function priceTicks(low: number, high: number): readonly number[] {
  const rough = (high - low) / MOST_TICKS;
  if (rough <= 0) return [];
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = NICE_STEPS.find((nice) => nice * power >= rough)! * power;
  const first = Math.ceil(low / step);
  return Array.from({ length: Math.max(0, Math.floor(high / step) - first + 1) }, (_, index) => (first + index) * step);
}

const FEWEST_TICK_GAP = 44;

export interface DateTick {
  readonly index: number;
  readonly label: string;
}

export function dateTicks(dates: readonly KstDate[], unit: "month" | "year", xOf: (index: number) => number, end: number): readonly DateTick[] {
  const partOf = (date: KstDate) => date.slice(0, unit === "year" ? 4 : 7);
  let last = -Infinity;
  return dates.flatMap((date, index) => {
    const x = xOf(index);
    if (index === 0 || partOf(dates[index - 1]!) === partOf(date) || x - last < FEWEST_TICK_GAP || x > end) return [];
    last = x;
    return [{ index, label: unit === "year" ? `${date.slice(0, 4)}년` : `${Number(date.slice(5, 7))}월` }];
  });
}
