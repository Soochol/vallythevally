import type { CSSProperties } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import {
  type FillClock,
  FILL_CLOCK_NOTE,
  fillOpacity,
  fillsInWindow,
  type FillSummary,
  fillWindowSeconds,
  type ReplayFill,
  summarizeFills,
} from "../../journal/replayFills";
import { SIDE_LABEL } from "../../lib/orderSide";
import { type TickRule, tickSize } from "../../lib/tick";
import { chipVisible, type LadderRow } from "../market-window/ladder";
import { formatQuantity } from "../market-window/format";

export interface FillCell {
  readonly quantity: number;
  readonly opacity: number;
}

export interface SideFills {
  readonly buy: FillCell | null;
  readonly sell: FillCell | null;
}

export interface LadderFills {
  readonly byPrice: ReadonlyMap<number, SideFills>;
  readonly note: string | null;
}

export interface LadderFillSummary extends FillSummary {
  readonly note: string | null;
}

interface SideBucket {
  quantity: number;
  latestSecond: number;
}

interface PriceBucket {
  buy: SideBucket | null;
  sell: SideBucket | null;
}

export function snapToTick(price: number, rule: TickRule): number {
  const tick = tickSize(price, rule);
  return Math.round(price / tick) * tick;
}

export function ladderFillsOf(fills: readonly ReplayFill[], clock: FillClock, rule: TickRule, secondOfDay: number, speed = 1): LadderFills | null {
  const windowSeconds = fillWindowSeconds(speed);
  const active = fillsInWindow(fills, secondOfDay, windowSeconds);
  if (active.length === 0) return null;
  const buckets = new Map<number, PriceBucket>();
  for (const fill of active) {
    const snapped = snapToTick(fill.price, rule);
    let priceBucket = buckets.get(snapped);
    if (priceBucket === undefined) {
      priceBucket = { buy: null, sell: null };
      buckets.set(snapped, priceBucket);
    }
    const existing = priceBucket[fill.side];
    if (existing === null) {
      priceBucket[fill.side] = { quantity: fill.quantity, latestSecond: fill.secondOfDay };
    } else {
      existing.quantity += fill.quantity;
      if (fill.secondOfDay > existing.latestSecond) existing.latestSecond = fill.secondOfDay;
    }
  }
  const cellOf = (bucket: SideBucket | null): FillCell | null =>
    bucket === null ? null : { quantity: bucket.quantity, opacity: fillOpacity(secondOfDay - bucket.latestSecond, windowSeconds) };
  const byPrice = new Map<number, SideFills>();
  for (const [price, bucket] of buckets) {
    byPrice.set(price, { buy: cellOf(bucket.buy), sell: cellOf(bucket.sell) });
  }
  return { byPrice, note: FILL_CLOCK_NOTE[clock] };
}

export function ladderFillSummaryOf(fills: readonly ReplayFill[], clock: FillClock): LadderFillSummary | null {
  const summary = summarizeFills(fills);
  return summary === null ? null : { ...summary, note: FILL_CLOCK_NOTE[clock] };
}

export function sameFillCell(a: FillCell | null, b: FillCell | null): boolean {
  return a === b || (a !== null && b !== null && a.quantity === b.quantity && a.opacity === b.opacity);
}

export function sameLadderFills(a: LadderFills | null, b: LadderFills | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.note !== b.note || a.byPrice.size !== b.byPrice.size) return false;
  for (const [price, sides] of a.byPrice) {
    const other = b.byPrice.get(price);
    if (other === undefined || !sameFillCell(sides.buy, other.buy) || !sameFillCell(sides.sell, other.sell)) return false;
  }
  return true;
}

export function sameLadderFillSummary(a: LadderFillSummary | null, b: LadderFillSummary | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.note === b.note
    && a.buy.quantity === b.buy.quantity
    && a.buy.count === b.buy.count
    && a.sell.quantity === b.sell.quantity
    && a.sell.count === b.sell.count
  );
}

export function fillAt(fills: LadderFills | null | undefined, side: OrderSide, row: LadderRow, repeated: ReadonlySet<number> | null): FillCell | null {
  if (fills === null || fills === undefined || row.price === null || !chipVisible(side, row, repeated)) return null;
  return fills.byPrice.get(row.price)?.[side] ?? null;
}

export const fillTitle = (side: OrderSide, quantity: number, note: string | null): string => {
  const label = `${SIDE_LABEL[side]} ${formatQuantity(quantity)}`;
  return note === null ? label : `${label} · ${note}`;
};

const LEAD_EM = 1;

const SHORT_SIDE_EM = 1.2;

const DIGIT_EM = 0.63;

const GUTTER_PAD_EM = 0.6;

export interface FillMarkWidths {
  readonly full: string;
  readonly short: string;
}

export function fillMarkWidths(quantities: readonly number[]): FillMarkWidths | null {
  let widest = 0;
  for (const quantity of quantities) if (quantity > 0) widest = Math.max(widest, formatQuantity(quantity).length);
  if (widest === 0) return null;
  const shortEm = Math.round((SHORT_SIDE_EM + widest * DIGIT_EM + GUTTER_PAD_EM) * 100) / 100;
  const widthOf = (em: number) => `calc(var(--mw-card-fs, var(--fs-xs)) * ${em})`;
  return { full: widthOf(Math.round((shortEm + LEAD_EM) * 100) / 100), short: widthOf(shortEm) };
}

export const NO_FILL_SELLS: readonly number[] = [];

export function boxFillStyle(quantity: number): CSSProperties | undefined {
  const widths = fillMarkWidths([quantity]);
  return widths === null ? undefined : ({ "--fill-box-full": widths.full, "--fill-box-short": widths.short } as CSSProperties);
}
