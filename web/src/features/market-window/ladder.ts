import type { OrderSide } from "../../api/generated/OrderSide";
import { stepPrice, type PriceBounds, type TickRule, withinBounds } from "../../lib/tick";

export const LADDER_ROWS = 20;
export const ROWS_ABOVE_BASE = 10;

export interface BookLevel {
  readonly price: number;
  readonly quantity: number;
  readonly change: number;
}

export interface LadderRow {
  readonly key: string;
  readonly price: number | null;
  readonly ask: BookLevel | null;
  readonly bid: BookLevel | null;
  readonly askRatio: number;
  readonly bidRatio: number;
  readonly current: boolean;
  readonly repeat: boolean;
  readonly rate: number | null;
}

export interface LadderQuotes {
  readonly asks: readonly BookLevel[];
  readonly bids: readonly BookLevel[];
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
}

export interface LadderInput extends LadderQuotes {
  readonly bounds: PriceBounds;
  readonly tickRule: TickRule;
  readonly skipSpreadGap?: boolean;
}

const usablePrice = (price: number | null): price is number => price !== null && Number.isFinite(price) && price > 0;

const rateOf = (price: number | null, previousClose: number | null): number | null =>
  price !== null && previousClose !== null && previousClose > 0 ? ((price - previousClose) / previousClose) * 100 : null;

export function basePrice({ bids, lastPrice, previousClose }: LadderQuotes): number | null {
  if (usablePrice(lastPrice)) return lastPrice;
  const bestBid = Math.max(0, ...bids.map((level) => level.price).filter(usablePrice));
  if (bestBid > 0) return bestBid;
  return usablePrice(previousClose) ? previousClose : null;
}

function gridAround(anchor: number, anchorRow: number, bounds: PriceBounds, rule: TickRule): (number | null)[] {
  const listed = (price: number): number | null => (withinBounds(price, bounds) ? price : null);
  const prices = Array<number | null>(LADDER_ROWS).fill(null);
  prices[anchorRow] = listed(anchor);
  let price = anchor;
  for (let row = anchorRow - 1; row >= 0; row--) {
    price = stepPrice(price, 1, rule);
    prices[row] = listed(price);
  }
  price = anchor;
  for (let row = anchorRow + 1; row < LADDER_ROWS; row++) {
    price = stepPrice(price, -1, rule);
    prices[row] = listed(price);
  }
  return prices;
}

export function gridPrices(base: number | null, bounds: PriceBounds, rule: TickRule): (number | null)[] {
  return base === null ? Array<null>(LADDER_ROWS).fill(null) : gridAround(base, ROWS_ABOVE_BASE, bounds, rule);
}

const usableQuantity = (level: BookLevel | null): number => (level !== null && Number.isFinite(level.quantity) && level.quantity > 0 ? level.quantity : 0);

function levelsByPrice(levels: readonly BookLevel[]): Map<number, BookLevel> {
  const byPrice = new Map<number, BookLevel>();
  for (const level of levels) {
    const same = byPrice.get(level.price);
    byPrice.set(level.price, same ? { price: level.price, quantity: same.quantity + level.quantity, change: same.change + level.change } : level);
  }
  return byPrice;
}

const SINGLE_PRICE_MAX_LEVELS = 3;

const pricedLevels = (levels: readonly BookLevel[]): BookLevel[] => levels.filter((level) => usablePrice(level.price));

const activePricedLevels = (levels: readonly BookLevel[]): BookLevel[] => {
  const priced = pricedLevels(levels);
  const active = priced.filter((level) => usableQuantity(level) > 0);
  return active.length > 0 ? active : priced;
};

export function trimSinglePriceLevels(levels: readonly BookLevel[], side: "ask" | "bid"): BookLevel[] {
  const sorted = [...activePricedLevels(levels)].sort((a, b) => (side === "ask" ? a.price - b.price : b.price - a.price));
  return sorted.slice(0, SINGLE_PRICE_MAX_LEVELS);
}

export function isSinglePriceBook({ asks, bids }: LadderQuotes): boolean {
  const askCount = activePricedLevels(asks).length;
  const bidCount = activePricedLevels(bids).length;
  return askCount <= SINGLE_PRICE_MAX_LEVELS && bidCount <= SINGLE_PRICE_MAX_LEVELS && askCount + bidCount > 0;
}

function singlePricePrices({ asks, bids }: LadderQuotes): (number | null)[] {
  const distinct = (levels: readonly BookLevel[]) => [...new Set(activePricedLevels(levels).map((level) => level.price))];
  const askPrices = distinct(asks).sort((a, b) => a - b).slice(0, SINGLE_PRICE_MAX_LEVELS);
  const bidPrices = distinct(bids).sort((a, b) => b - a).slice(0, SINGLE_PRICE_MAX_LEVELS);
  const prices = Array<number | null>(LADDER_ROWS).fill(null);
  askPrices.forEach((price, rank) => { prices[ROWS_ABOVE_BASE - 1 - rank] = price; });
  bidPrices.forEach((price, rank) => { prices[ROWS_ABOVE_BASE + rank] = price; });
  return prices;
}

export interface LadderPrices {
  readonly prices: readonly (number | null)[];
  readonly sidesSplit: boolean;
}

const bestAskPrice = ({ asks }: LadderQuotes): number | null => {
  const prices = activePricedLevels(asks).map((level) => level.price);
  return prices.length > 0 ? Math.min(...prices) : null;
};

const bestBidPrice = ({ bids }: LadderQuotes): number | null => {
  const prices = activePricedLevels(bids).map((level) => level.price);
  return prices.length > 0 ? Math.max(...prices) : null;
};

function distinctBoundedPrices(levels: readonly BookLevel[], bounds: PriceBounds, direction: 1 | -1): number[] {
  const unique = new Set<number>();
  for (const level of activePricedLevels(levels)) {
    if (withinBounds(level.price, bounds)) unique.add(level.price);
  }
  return [...unique].sort((a, b) => (direction === 1 ? a - b : b - a)).slice(0, ROWS_ABOVE_BASE);
}

function fillCompactSide(quoted: readonly number[], fallbackAnchor: number | null, bounds: PriceBounds, rule: TickRule, direction: 1 | -1): (number | null)[] {
  const listed = (price: number): number | null => (withinBounds(price, bounds) ? price : null);
  const side = Array<number | null>(ROWS_ABOVE_BASE).fill(null);
  for (let rank = 0; rank < quoted.length; rank++) side[rank] = quoted[rank]!;
  let cursor = quoted.length > 0 ? quoted[quoted.length - 1]! : fallbackAnchor;
  if (cursor === null) return side;
  for (let rank = quoted.length; rank < ROWS_ABOVE_BASE; rank++) {
    cursor = stepPrice(cursor, direction, rule);
    side[rank] = listed(cursor);
  }
  return side;
}

function compactLadderPrices(input: LadderInput): LadderPrices {
  const { asks, bids, bounds, tickRule } = input;
  const askPrices = distinctBoundedPrices(asks, bounds, 1);
  const bidPrices = distinctBoundedPrices(bids, bounds, -1);
  if (askPrices.length === 0 && bidPrices.length === 0) {
    return { prices: gridPrices(basePrice(input), bounds, tickRule), sidesSplit: false };
  }
  const bestAsk = askPrices[0] ?? null;
  const bestBid = bidPrices[0] ?? null;
  const askSide = fillCompactSide(askPrices, bestBid, bounds, tickRule, 1);
  const bidSide = fillCompactSide(bidPrices, bestAsk, bounds, tickRule, -1);
  const prices = Array<number | null>(LADDER_ROWS).fill(null);
  for (let rank = 0; rank < ROWS_ABOVE_BASE; rank++) {
    prices[ROWS_ABOVE_BASE - 1 - rank] = askSide[rank]!;
    prices[ROWS_ABOVE_BASE + rank] = bidSide[rank]!;
  }
  return { prices, sidesSplit: bestAsk !== null && bestBid !== null && bestBid >= bestAsk };
}

function splitSideGrid(bestAsk: number, bestBid: number, bounds: PriceBounds, rule: TickRule): (number | null)[] {
  const listed = (price: number): number | null => (withinBounds(price, bounds) ? price : null);
  const prices = Array<number | null>(LADDER_ROWS).fill(null);
  let price = bestAsk;
  prices[ROWS_ABOVE_BASE - 1] = listed(price);
  for (let row = ROWS_ABOVE_BASE - 2; row >= 0; row--) {
    price = stepPrice(price, 1, rule);
    prices[row] = listed(price);
  }
  price = bestBid;
  prices[ROWS_ABOVE_BASE] = listed(price);
  for (let row = ROWS_ABOVE_BASE + 1; row < LADDER_ROWS; row++) {
    price = stepPrice(price, -1, rule);
    prices[row] = listed(price);
  }
  return prices;
}

function askAnchoredLadder(input: LadderInput, bestAsk: number): LadderPrices {
  const { bounds, tickRule } = input;
  const bestBid = bestBidPrice(input);
  if (bestBid !== null && bestBid >= bestAsk) {
    return { prices: splitSideGrid(bestAsk, bestBid, bounds, tickRule), sidesSplit: true };
  }
  return { prices: gridAround(bestAsk, ROWS_ABOVE_BASE - 1, bounds, tickRule), sidesSplit: false };
}

export function defaultLadderPrices(input: LadderInput): LadderPrices {
  if (isSinglePriceBook(input)) return { prices: singlePricePrices(input), sidesSplit: true };
  if (input.skipSpreadGap) return compactLadderPrices(input);
  const bestAsk = bestAskPrice(input);
  if (bestAsk !== null) return askAnchoredLadder(input, bestAsk);
  return { prices: gridPrices(bestBidPrice(input) ?? basePrice(input), input.bounds, input.tickRule), sidesSplit: false };
}

export function maxBookQuantity({ asks, bids }: Pick<LadderQuotes, "asks" | "bids">): number {
  let largest = 0;
  for (const level of levelsByPrice(asks).values()) {
    const quantity = usableQuantity(level);
    if (quantity > largest) largest = quantity;
  }
  for (const level of levelsByPrice(bids).values()) {
    const quantity = usableQuantity(level);
    if (quantity > largest) largest = quantity;
  }
  return largest;
}

export function buildLadderRows(
  prices: readonly (number | null)[],
  { asks, bids, lastPrice, previousClose }: LadderQuotes,
  sidesSplit = false,
  largestQuantity?: number,
): LadderRow[] {
  const asksAt = levelsByPrice(asks);
  const bidsAt = levelsByPrice(bids);
  const priced = prices.map((price, index) => ({
    price,
    ask: price === null || (sidesSplit && index >= ROWS_ABOVE_BASE) ? null : asksAt.get(price) ?? null,
    bid: price === null || (sidesSplit && index < ROWS_ABOVE_BASE) ? null : bidsAt.get(price) ?? null,
  }));
  let largest = largestQuantity ?? 0;
  if (largestQuantity === undefined) {
    for (const { ask, bid } of priced) {
      const askQty = usableQuantity(ask);
      const bidQty = usableQuantity(bid);
      if (askQty > largest) largest = askQty;
      if (bidQty > largest) largest = bidQty;
    }
  }
  const ratio = (level: BookLevel | null): number => (largest > 0 ? usableQuantity(level) / largest : 0);
  const shown = new Set<number>();
  return priced.map(({ price, ask, bid }, index) => {
    const repeat = price !== null && shown.has(price);
    if (price !== null) shown.add(price);
    return {
      key: price === null ? `blank-${index}` : sidesSplit ? `${index < ROWS_ABOVE_BASE ? "ask" : "bid"}-${price}` : `p-${price}`,
      price,
      ask,
      bid,
      askRatio: ratio(ask),
      bidRatio: ratio(bid),
      current: price !== null && price === lastPrice && !repeat,
      repeat,
      rate: rateOf(price, previousClose),
    };
  });
}

export type LimitKind = "upper" | "lower";

export const LIMIT_ROW_COUNT = 2;

export interface LimitRows {
  readonly upper: LadderRow;
  readonly lower: LadderRow;
}

export function limitRowsOf(rows: readonly LadderRow[], limits: PriceBounds | null, previousClose: number | null): LimitRows {
  const listed = new Set<number>();
  for (const row of rows) if (row.price !== null) listed.add(row.price);
  const rowOf = (kind: LimitKind): LadderRow => {
    const limit = limits?.[kind] ?? null;
    const price = usablePrice(limit) && !listed.has(limit) ? limit : null;
    return { key: `limit-${kind}`, price, ask: null, bid: null, askRatio: 0, bidRatio: 0, current: false, repeat: false, rate: rateOf(price, previousClose) };
  };
  return { upper: rowOf("upper"), lower: rowOf("lower") };
}

export function buildLadder(input: LadderInput): LadderRow[] {
  return buildLadderRows(gridPrices(basePrice(input), input.bounds, input.tickRule), input);
}

export function buildDefaultLadder(input: LadderInput): LadderRow[] {
  const { prices, sidesSplit } = defaultLadderPrices(input);
  return buildLadderRows(prices, input, sidesSplit);
}

export function withVisibleRepeats(rows: readonly LadderRow[], lastPrice: number | null): readonly LadderRow[] {
  if (!rows.some((row) => row.repeat)) return rows;
  const shown = new Set<number>();
  return rows.map((row) => {
    const repeat = row.price !== null && shown.has(row.price);
    if (row.price !== null) shown.add(row.price);
    const current = row.price !== null && row.price === lastPrice && !repeat;
    return row.repeat === repeat && row.current === current ? row : { ...row, repeat, current };
  });
}

export function repeatedPrices(rows: readonly LadderRow[]): ReadonlySet<number> | null {
  let repeated: Set<number> | null = null;
  for (const row of rows) {
    if (row.repeat && row.price !== null) {
      repeated ??= new Set();
      repeated.add(row.price);
    }
  }
  return repeated;
}

export const chipVisible = (side: OrderSide, row: LadderRow, repeated: ReadonlySet<number> | null): boolean =>
  row.price === null || repeated === null || !repeated.has(row.price) ? true : side === "buy" ? row.repeat : !row.repeat;

export interface RatioSplit {
  readonly buy: number;
  readonly sell: number;
}

export function ratioSplit(buy: number, sell: number): RatioSplit {
  const total = buy + sell;
  if (!(total > 0)) return { buy: 50, sell: 50 };
  return { buy: (buy / total) * 100, sell: (sell / total) * 100 };
}
