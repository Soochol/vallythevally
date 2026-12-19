import type { Broker } from "../api/generated/Broker";
import type { OrderSide } from "../api/generated/OrderSide";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { parseTimeToSeconds } from "./timeOfDay";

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

export type UnknownPositionReason = "balance_failed" | "history_cut" | "history_failed" | "quantity_mismatch";

export type PositionState =
  | { readonly kind: "known"; readonly position: Position | null }
  | { readonly kind: "unknown"; readonly reason: UnknownPositionReason };

export type ReplayHolding = { readonly kind: "loading" } | PositionState;

export const fillClockOf = (broker: Broker): FillClock => (broker === "kis" ? "order" : "fill");

export const FILL_CLOCK_NOTE: Readonly<Record<FillClock, string | null>> = { fill: null, order: "주문 시각 기준" };

export const FILL_WINDOW_MIN_SECONDS = 3;

export const FILL_WINDOW_REAL_SECONDS = 0.9;

export const FILL_MIN_OPACITY = 0.25;

export interface SideFillSummary {
  readonly quantity: number;
  readonly count: number;
}

export interface FillSummary {
  readonly buy: SideFillSummary;
  readonly sell: SideFillSummary;
}

export function fillWindowSeconds(speed: number): number {
  const effectiveSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
  return Math.max(FILL_WINDOW_MIN_SECONDS, Math.round(effectiveSpeed * FILL_WINDOW_REAL_SECONDS * 1000) / 1000);
}

export function fillsThrough(fills: readonly ReplayFill[], secondOfDay: number): readonly ReplayFill[] {
  return fills.filter((fill) => fill.secondOfDay <= secondOfDay);
}

export function fillsInWindow(fills: readonly ReplayFill[], secondOfDay: number, windowSeconds: number): readonly ReplayFill[] {
  const start = secondOfDay - windowSeconds;
  return fills.filter((fill) => fill.secondOfDay > start && fill.secondOfDay <= secondOfDay);
}

export function fillOpacity(ageSeconds: number, windowSeconds: number): number {
  if (!(windowSeconds > 0)) return FILL_MIN_OPACITY;
  const progress = Math.min(1, Math.max(0, ageSeconds / windowSeconds));
  const raw = 1 - progress * (1 - FILL_MIN_OPACITY);
  return Math.round(raw * 1000) / 1000;
}

export function summarizeFills(fills: readonly ReplayFill[]): FillSummary | null {
  let buyQuantity = 0;
  let buyCount = 0;
  let sellQuantity = 0;
  let sellCount = 0;
  for (const fill of fills) {
    if (fill.side === "buy") {
      buyQuantity += fill.quantity;
      buyCount += 1;
    } else {
      sellQuantity += fill.quantity;
      sellCount += 1;
    }
  }
  if (buyCount === 0 && sellCount === 0) return null;
  return {
    buy: { quantity: buyQuantity, count: buyCount },
    sell: { quantity: sellQuantity, count: sellCount },
  };
}

const SIDE_ORDER: Readonly<Record<OrderSide, number>> = { buy: 0, sell: 1 };

export function fillsOfSymbol(executions: readonly TradingExecution[], code: string): readonly ReplayFill[] {
  return executions
    .filter((execution) => execution.code === code && execution.quantity > 0 && execution.price > 0)
    .map((execution) => ({
      orderNo: execution.orderNo,
      fill: { side: execution.side, quantity: execution.quantity, price: execution.price, secondOfDay: parseTimeToSeconds(execution.time) },
    }))
    .sort(
      (a, b) =>
        a.fill.secondOfDay - b.fill.secondOfDay ||
        a.orderNo.localeCompare(b.orderNo, undefined, { numeric: true }) ||
        SIDE_ORDER[a.fill.side] - SIDE_ORDER[b.fill.side],
    )
    .map((row) => row.fill);
}

export function fillTotals(fills: readonly ReplayFill[]): readonly FillTotal[] {
  const totals = new Map<string, FillTotal>();
  for (const fill of fills) {
    const key = `${fill.side}:${fill.price}`;
    const total = totals.get(key);
    totals.set(key, { side: fill.side, price: fill.price, quantity: (total?.quantity ?? 0) + fill.quantity });
  }
  return [...totals.values()];
}

const KNOWN_FLAT: PositionState = { kind: "known", position: null };

export function positionAfter(opening: PositionState, fills: readonly ReplayFill[]): PositionState {
  if (opening.kind === "unknown" || fills.length === 0) return opening;
  let held = opening.position?.quantity ?? 0;
  let average = opening.position?.averagePrice ?? 0;
  for (const fill of fills) {
    if (fill.side === "buy") {
      average = (held * average + fill.quantity * fill.price) / (held + fill.quantity);
      held += fill.quantity;
      continue;
    }
    if (fill.quantity > held) return { kind: "unknown", reason: "quantity_mismatch" };
    held -= fill.quantity;
  }
  if (held === 0) return KNOWN_FLAT;
  return { kind: "known", position: { quantity: held, averagePrice: average } };
}
