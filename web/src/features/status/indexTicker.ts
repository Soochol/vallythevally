import type { GlobalIndexId } from "../../api/generated/GlobalIndexId";
import type { GlobalIndexQuote } from "../../api/generated/GlobalIndexQuote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { UsIndexFuturesId } from "../../api/generated/UsIndexFuturesId";
import type { UsIndexFuturesQuote } from "../../api/generated/UsIndexFuturesQuote";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import type { WatchQuote } from "../../stores/quoteBook";

export const TICKER_ROTATE_MS = 8_000;
export const TICKER_SLIDE_MS = 240;

export type TickerGroup = "domestic" | "us" | "futures";
export type TickerTone = "up" | "down" | "flat";
export type FuturesTickerId = `${UsIndexFuturesId}_futures`;
export type TickerItemId = "kospi" | "kosdaq" | "kospi200" | GlobalIndexId | FuturesTickerId;

export interface TickerGroupNote {
  readonly lead: string | null;
  readonly trail: string;
}

export type TickerGroupNotes = Readonly<Record<TickerGroup, TickerGroupNote | null>>;

const NEW_YORK_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

const SPOT_OPEN_MINUTE = 9 * 60 + 30;
const SPOT_CLOSE_MINUTE = 16 * 60;
const SPOT_EARLY_CLOSE_MINUTE = 13 * 60;
const SPOT_FRESH_SECONDS = 30 * 60;
const FUTURES_FRESH_SECONDS = 2 * 60 * 60;
const FUTURES_LEAD = "미국 선물";
const FUTURES_DELAY = "10분 지연";
const VIX_DELAY = "15분 지연";

function newYorkTime(at: UnixSeconds) {
  const parts = new Map(NEW_YORK_CLOCK.formatToParts(at * 1000).map((part) => [part.type, part.value]));
  const weekday = parts.get("weekday");
  return {
    weekday,
    weekend: weekday === "Sat" || weekday === "Sun",
    month: Number(parts.get("month")),
    day: Number(parts.get("day")),
    minuteOfDay: Number(parts.get("hour")) * 60 + Number(parts.get("minute")),
  };
}

function newestAsOf(quotes: readonly { readonly asOf: UnixSeconds }[]): UnixSeconds | null {
  return quotes.length === 0 ? null : Math.max(...quotes.map((quote) => quote.asOf));
}

const OFF_SESSION_IDS: ReadonlySet<GlobalIndexId> = new Set(["usd_krw", "vix"]);

const newestSpotAsOf = (globalItems: readonly GlobalIndexQuote[]): UnixSeconds | null =>
  newestAsOf(globalItems.filter((item) => !OFF_SESSION_IDS.has(item.id)));

function closedText(asOf: UnixSeconds): string {
  const { month, day } = newYorkTime(asOf);
  return `${month}월 ${day}일 마감`;
}

type NewYorkTime = ReturnType<typeof newYorkTime>;

function closesEarly({ weekday, month, day }: NewYorkTime): boolean {
  const dayAfterThanksgiving = month === 11 && weekday === "Fri" && day >= 23 && day <= 29;
  return dayAfterThanksgiving || (month === 12 && day === 24) || (month === 7 && day === 3);
}

export function isUsSpotOpen(globalItems: readonly GlobalIndexQuote[], now: UnixSeconds): boolean {
  const asOf = newestSpotAsOf(globalItems);
  if (asOf === null || now - asOf > SPOT_FRESH_SECONDS) return false;
  const newYork = newYorkTime(now);
  const closeMinute = closesEarly(newYork) ? SPOT_EARLY_CLOSE_MINUTE : SPOT_CLOSE_MINUTE;
  return !newYork.weekend && newYork.minuteOfDay >= SPOT_OPEN_MINUTE && newYork.minuteOfDay < closeMinute;
}

export function tickerGroupNotes(
  globalItems: readonly GlobalIndexQuote[],
  futures: readonly UsIndexFuturesQuote[],
  now: UnixSeconds,
): TickerGroupNotes {
  const spotAsOf = newestSpotAsOf(globalItems);
  const futuresAsOf = newestAsOf(futures);
  return {
    domestic: null,
    us: spotAsOf === null || isUsSpotOpen(globalItems, now) ? null : { lead: null, trail: closedText(spotAsOf) },
    futures:
      futuresAsOf === null
        ? null
        : { lead: FUTURES_LEAD, trail: now - futuresAsOf > FUTURES_FRESH_SECONDS ? closedText(futuresAsOf) : FUTURES_DELAY },
  };
}

export interface TickerItem {
  readonly id: TickerItemId;
  readonly label: string;
  readonly priceText: string;
  readonly rateText: string | null;
  readonly tone: TickerTone;
  readonly delayText: string | null;
  readonly hideRank: number | null;
}

interface DomesticIndexSpec {
  readonly id: "kospi" | "kosdaq" | "kospi200";
  readonly symbol: SymbolCode;
  readonly label: string;
  readonly hideRank: number | null;
}

interface GlobalTickerSpec {
  readonly id: GlobalIndexId;
  readonly label: string;
  readonly hideRank: number | null;
}

const DOMESTIC_INDEX_SPECS: readonly DomesticIndexSpec[] = [
  { id: "kospi", symbol: "IDX:001", label: "코스피", hideRank: null },
  { id: "kosdaq", symbol: "IDX:101", label: "코스닥", hideRank: null },
  { id: "kospi200", symbol: "IDX:201", label: "코스피200", hideRank: 2 },
];

export const DOMESTIC_INDEX_SYMBOLS: readonly SymbolCode[] = DOMESTIC_INDEX_SPECS.map((spec) => spec.symbol);

const USD_KRW_SPEC: GlobalTickerSpec = { id: "usd_krw", label: "원/달러", hideRank: 1 };

const US_INDEX_SPECS: readonly GlobalTickerSpec[] = [
  { id: "nasdaq", label: "나스닥", hideRank: null },
  { id: "sp500", label: "S&P500", hideRank: 5 },
  { id: "dow", label: "다우", hideRank: 3 },
  { id: "sox", label: "필라델피아 반도체", hideRank: 4 },
  { id: "russell2000", label: "러셀2000", hideRank: 2 },
  { id: "vix", label: "VIX", hideRank: 1 },
];

interface FuturesTickerSpec {
  readonly id: UsIndexFuturesId;
  readonly label: string;
  readonly hideRank: number | null;
}

const US_FUTURES_SPECS: readonly FuturesTickerSpec[] = [
  { id: "nasdaq100", label: "나스닥100", hideRank: null },
  { id: "sp500", label: "S&P500", hideRank: 3 },
  { id: "dow", label: "다우", hideRank: 2 },
  { id: "russell2000", label: "러셀2000", hideRank: 1 },
];

export function formatTickerPrice(price: number): string {
  return formatPrice(price, true);
}

export function formatTickerRate(rate: number): { readonly text: string; readonly tone: TickerTone } {
  const rounded = Math.round(rate * 100) / 100;
  return { text: formatPercent(rounded), tone: direction(rounded) };
}

function itemFromGlobal(spec: GlobalTickerSpec, quote: GlobalIndexQuote): TickerItem {
  const rate = formatTickerRate(quote.changeRate);
  return {
    id: spec.id,
    label: spec.label,
    priceText: formatTickerPrice(quote.price),
    rateText: rate.text,
    tone: rate.tone,
    delayText: null,
    hideRank: spec.hideRank,
  };
}

export function buildDomesticTickerItems(
  quotes: ReadonlyMap<SymbolCode, WatchQuote>,
  globalItems: readonly GlobalIndexQuote[],
): readonly TickerItem[] {
  const items: TickerItem[] = DOMESTIC_INDEX_SPECS.map((spec) => {
    const quote = quotes.get(spec.symbol)?.quote;
    if (quote === undefined) {
      return {
        id: spec.id,
        label: spec.label,
        priceText: "—",
        rateText: null,
        tone: "flat",
        delayText: null,
        hideRank: spec.hideRank,
      };
    }
    const rate = formatTickerRate(quote.changeRate);
    return {
      id: spec.id,
      label: spec.label,
      priceText: formatTickerPrice(quote.price),
      rateText: rate.text,
      tone: rate.tone,
      delayText: null,
      hideRank: spec.hideRank,
    };
  });
  const fx = globalItems.find((entry) => entry.id === USD_KRW_SPEC.id);
  if (fx !== undefined) items.push(itemFromGlobal(USD_KRW_SPEC, fx));
  return items;
}

export function buildUsTickerItems(globalItems: readonly GlobalIndexQuote[], spotOpen: boolean): readonly TickerItem[] {
  const byId = new Map<GlobalIndexId, GlobalIndexQuote>();
  for (const item of globalItems) byId.set(item.id, item);
  const items: TickerItem[] = [];
  for (const spec of US_INDEX_SPECS) {
    const quote = byId.get(spec.id);
    if (quote === undefined) continue;
    const item = itemFromGlobal(spec, quote);
    items.push(spec.id === "vix" && spotOpen ? { ...item, delayText: VIX_DELAY } : item);
  }
  return items;
}

export function buildFuturesTickerItems(futures: readonly UsIndexFuturesQuote[]): readonly TickerItem[] {
  const byId = new Map<UsIndexFuturesId, UsIndexFuturesQuote>();
  for (const item of futures) byId.set(item.id, item);
  const items: TickerItem[] = [];
  for (const spec of US_FUTURES_SPECS) {
    const quote = byId.get(spec.id);
    if (quote === undefined) continue;
    const rate = formatTickerRate(quote.changeRate);
    items.push({
      id: `${spec.id}_futures`,
      label: spec.label,
      priceText: formatTickerPrice(quote.price),
      rateText: rate.text,
      tone: rate.tone,
      delayText: null,
      hideRank: spec.hideRank,
    });
  }
  return items;
}

export function tickerGroupsInOrder(usItems: readonly TickerItem[], futuresItems: readonly TickerItem[]): readonly TickerGroup[] {
  const groups: TickerGroup[] = ["domestic"];
  if (usItems.length > 0) groups.push("us");
  if (futuresItems.length > 0) groups.push("futures");
  return groups;
}

export const canRotateTicker = (groups: readonly TickerGroup[]): boolean => groups.length > 1;

export function nextTickerGroup(current: TickerGroup, groups: readonly TickerGroup[]): TickerGroup {
  const index = groups.indexOf(current);
  return groups[(index + 1) % groups.length] ?? "domestic";
}

export function fitTickerItems(
  items: readonly TickerItem[],
  widths: ReadonlyMap<TickerItemId, number>,
  separatorWidth: number,
  availableWidth: number,
): readonly TickerItem[] {
  if (availableWidth <= 0 || items.length === 0) return items;
  const removable = items
    .filter((item): item is TickerItem & { readonly hideRank: number } => item.hideRank !== null)
    .sort((a, b) => a.hideRank - b.hideRank);
  const hidden = new Set<TickerItemId>();
  const measureTotal = (): number => {
    let total = 0;
    let count = 0;
    for (const item of items) {
      if (hidden.has(item.id)) continue;
      total += widths.get(item.id) ?? 0;
      count += 1;
    }
    return count > 1 ? total + (count - 1) * separatorWidth : total;
  };
  for (const candidate of removable) {
    if (measureTotal() <= availableWidth) break;
    hidden.add(candidate.id);
  }
  return hidden.size === 0 ? items : items.filter((item) => !hidden.has(item.id));
}
