import type { Broker } from "../api/generated/Broker";
import type { OrderSide } from "../api/generated/OrderSide";

export interface ReplayFill {
  readonly side: OrderSide;
  readonly quantity: number;
  readonly price: number;
  readonly secondOfDay: number;
}

export interface FillTotal {
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
}

export type FillClock = "fill" | "order";

export interface Position {
  readonly quantity: number;
  readonly averagePrice: number;
}

export type UnknownPositionReason = "history_cut" | "history_failed" | "quantity_mismatch";

export type PositionState =
  | { readonly kind: "known"; readonly position: Position | null }
  | { readonly kind: "unknown"; readonly reason: UnknownPositionReason };

export type ReplayHolding = { readonly kind: "loading" } | PositionState;

export const fillClockOf = (broker: Broker): FillClock => (broker === "kis" ? "order" : "fill");

export const FILL_CLOCK_NOTE: Readonly<Record<FillClock, string | null>> = { fill: null, order: "주문 시각 기준" };

export function fillsThrough(fills: readonly ReplayFill[], secondOfDay: number): readonly ReplayFill[] {
  return fills.filter((fill) => fill.secondOfDay <= secondOfDay);
}
