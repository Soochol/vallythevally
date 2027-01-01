import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { OwnOrders } from "../market-window/PriceLadder";
import { isAmendableOrder } from "../order/orderRules";
import { useOpenOrders } from "../order/useOrderData";
import { useReadableOrderAccount } from "../order/useReadableOrderAccount";

export function ownOrdersOf(orders: readonly TradingOpenOrder[], code: SymbolCode): OwnOrders | null {
  const buy = new Map<number, number>();
  const sell = new Map<number, number>();
  for (const order of orders) {
    if (order.code !== code || order.openQuantity <= 0 || !isAmendableOrder(order)) continue;
    const side = order.side === "buy" ? buy : sell;
    side.set(order.price, (side.get(order.price) ?? 0) + order.openQuantity);
  }
  return buy.size + sell.size === 0 ? null : { buy, sell };
}

export function useOwnOrders(code: SymbolCode, active: boolean): OwnOrders | null {
  const account = useReadableOrderAccount(active);
  const { data } = useOpenOrders(account?.ref ?? null, account !== null);
  return useMemo(() => (account !== null && data !== undefined ? ownOrdersOf(data.orders, code) : null), [account, data, code]);
}
