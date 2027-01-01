import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { ordersRuntime } from "../../orders/start";
import { accountNeedsReconnect, useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomOnlyLink } from "../../stores/kiwoomLink";
import type { OwnOrders } from "../market-window/PriceLadder";
import { useOrderKeyMissing } from "../order/KeyGate";
import { isAmendableOrder } from "../order/orderRules";
import { useOrderWindowAccount } from "../order/useOrderAccount";
import { orderAccessOf, useOpenOrders } from "../order/useOrderData";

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
  const choice = useOrderWindowAccount();
  const link = useKiwoomOnlyLink();
  const keyMissing = useOrderKeyMissing();
  const accountRef = choice.current?.ref ?? null;
  const needsReconnect = useKeyPresenceStore((state) => accountNeedsReconnect(state, accountRef));
  const readable = active && !keyMissing && ordersRuntime() !== null && orderAccessOf(choice, link, undefined, needsReconnect).open;
  const { data } = useOpenOrders(accountRef, readable);
  return useMemo(() => (readable && data !== undefined ? ownOrdersOf(data.orders, code) : null), [readable, data, code]);
}
