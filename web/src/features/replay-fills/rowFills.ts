import type { CSSProperties } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import { type FillClock, FILL_CLOCK_NOTE, type FillTotal, type ReplayFill } from "../../journal/replayFills";
import { type TickRule, tickSize } from "../../lib/tick";
import { chipVisible, type LadderRow } from "../market-window/ladder";
import { formatQuantity } from "../market-window/format";
import { SIDE_LABEL } from "../order/orderRules";

export interface SideQuantities {
  readonly buy: number;
  readonly sell: number;
}

export interface LadderFills {
  readonly byPrice: ReadonlyMap<number, SideQuantities>;
  readonly note: string | null;
}

const NO_QUANTITIES: SideQuantities = { buy: 0, sell: 0 };

export function snapToTick(price: number, rule: TickRule): number {
  const tick = tickSize(price, rule);
  return Math.round(price / tick) * tick;
}

function sumTotals(fills: readonly ReplayFill[]): readonly FillTotal[] {
  const totals = new Map<string, FillTotal>();
  for (const { side, price, quantity } of fills) {
    const key = `${side}:${price}`;
    const total = totals.get(key);
    totals.set(key, { side, price, quantity: (total?.quantity ?? 0) + quantity });
  }
  return [...totals.values()];
}

export function ladderFillsOf(fills: readonly ReplayFill[], clock: FillClock, rule: TickRule): LadderFills | null {
  const byPrice = new Map<number, SideQuantities>();
  for (const { side, price, quantity } of sumTotals(fills)) {
    const snapped = snapToTick(price, rule);
    const held = byPrice.get(snapped) ?? NO_QUANTITIES;
    byPrice.set(snapped, side === "buy" ? { ...held, buy: held.buy + quantity } : { ...held, sell: held.sell + quantity });
  }
  return byPrice.size === 0 ? null : { byPrice, note: FILL_CLOCK_NOTE[clock] };
}

export function sameLadderFills(a: LadderFills | null, b: LadderFills | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.note !== b.note || a.byPrice.size !== b.byPrice.size) return false;
  for (const [price, quantities] of a.byPrice) {
    const other = b.byPrice.get(price);
    if (other === undefined || other.buy !== quantities.buy || other.sell !== quantities.sell) return false;
  }
  return true;
}

export function fillQuantityAt(fills: LadderFills | null | undefined, side: OrderSide, row: LadderRow, repeated: ReadonlySet<number> | null): number {
  if (fills === null || fills === undefined || row.price === null || !chipVisible(side, row, repeated)) return 0;
  return fills.byPrice.get(row.price)?.[side] ?? 0;
}

const MAN = 10_000;

export const compactQuantity = (quantity: number): string | null => (quantity < MAN ? null : `${Math.round(quantity / (MAN / 10)) / 10}만`);

export const fillTitle = (side: OrderSide, quantity: number, note: string | null): string => {
  const label = `${SIDE_LABEL[side]} ${formatQuantity(quantity)}`;
  return note === null ? label : `${label} · ${note}`;
};

const SIDE_EM = { full: 2.3, short: 1.3 } as const;

const DIGIT_EM = 0.63;

const GUTTER_PAD_EM = 0.6;

const emOf = (digits: number, side: number): number => Math.round((side + digits * DIGIT_EM + GUTTER_PAD_EM) * 100) / 100;

export function fillGutterStyle(quantities: readonly number[]): CSSProperties | null {
  let widest = 0;
  for (const quantity of quantities) if (quantity > 0) widest = Math.max(widest, formatQuantity(quantity).length);
  if (widest === 0) return null;
  const unit = "var(--mw-card-fs, var(--fs-xs))";
  return { "--fill-gutter": `calc(${unit} * ${emOf(widest, SIDE_EM.full)})`, "--fill-gutter-short": `calc(${unit} * ${emOf(widest, SIDE_EM.short)})` } as CSSProperties;
}
