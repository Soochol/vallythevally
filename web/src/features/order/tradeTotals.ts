import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";

export interface SideTotal {
  readonly count: number;
  readonly amount: number;
}

export interface TradeTotals {
  readonly amount: number | null;
  readonly buy: SideTotal;
  readonly sell: SideTotal;
}

export const openOrderAmount = (order: TradingOpenOrder): number | null => (order.price > 0 ? order.openQuantity * order.price : null);

export const executionAmount = (execution: TradingExecution): number => execution.quantity * execution.price;

export function tradeTotals<T extends { readonly side: OrderSide }>(rows: readonly T[], amountOf: (row: T) => number | null): TradeTotals {
  const sideTotal = (side: OrderSide): SideTotal => {
    const own = rows.filter((row) => row.side === side);
    return { count: own.length, amount: own.reduce((sum, row) => sum + (amountOf(row) ?? 0), 0) };
  };
  const buy = sideTotal("buy");
  const sell = sideTotal("sell");
  return { amount: rows.some((row) => amountOf(row) !== null) ? buy.amount + sell.amount : null, buy, sell };
}
