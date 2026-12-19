import { useEffect, useRef, useState } from "react";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { groupKey, type PriceGroup } from "./orderRules";
import { reportOrderFill, wasOrderFilledSince } from "../../stores/orderSound";

export const FILL_GHOST_MS = 900;
const NO_GHOSTS: ReadonlyMap<string, PriceGroup> = new Map();

const ordersOf = (groups: ReadonlyMap<string, PriceGroup>): ReadonlyMap<string, TradingOpenOrder> => {
  const orders = new Map<string, TradingOpenOrder>();
  for (const group of groups.values()) {
    for (const order of group.orders) orders.set(order.orderNo, order);
  }
  return orders;
};

export function useFilledGhosts(groups: ReadonlyMap<string, PriceGroup>): ReadonlyMap<string, PriceGroup> {
  const [ghosts, setGhosts] = useState(NO_GHOSTS);
  const previous = useRef<{ orders: ReadonlyMap<string, TradingOpenOrder>; at: number }>({ orders: new Map(), at: 0 });
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const next = ordersOf(groups);
    const born = new Map<string, PriceGroup>();
    for (const [orderNo, before] of previous.current.orders) {
      if (!wasOrderFilledSince(orderNo, previous.current.at)) continue;
      const after = next.get(orderNo);
      const remaining = after?.openQuantity ?? 0;
      if (remaining >= before.openQuantity) continue;
      reportOrderFill({ orderNo, code: before.code, side: before.side, price: before.price, filledQuantity: before.quantity - remaining, remaining });
      const key = groupKey(before.side, before.price);
      if (after === undefined && !groups.has(key)) born.set(key, { side: before.side, price: before.price, quantity: before.openQuantity, orders: [before] });
    }
    previous.current = { orders: next, at: Date.now() };
    if (born.size === 0) return;
    setGhosts((current) => new Map([...current, ...born]));
    for (const key of born.keys()) {
      clearTimeout(timers.current.get(key));
      timers.current.set(key, setTimeout(() => {
        timers.current.delete(key);
        setGhosts((current) => {
          const rest = new Map(current);
          rest.delete(key);
          return rest;
        });
      }, FILL_GHOST_MS));
    }
  }, [groups]);
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
  }, []);
  return ghosts;
}
