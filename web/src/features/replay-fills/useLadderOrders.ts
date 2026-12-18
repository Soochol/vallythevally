import { useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type RestingOrder, restingOrdersAt } from "../../journal/replayOrders";
import { groupKey, type PriceGroup } from "../order/orderRules";
import { type FillAccount, type ReplayMoment, useReplayDayOrderEvents } from "./useReplayFills";

export type RestingGroups = ReadonlyMap<string, PriceGroup>;

export function restingGroupsOf(orders: readonly RestingOrder[]): RestingGroups {
  const groups = new Map<string, PriceGroup>();
  for (const { side, price, quantity } of orders) {
    const key = groupKey(side, price);
    groups.set(key, { side, price, quantity: (groups.get(key)?.quantity ?? 0) + quantity, orders: [] });
  }
  return groups;
}

export function sameRestingGroups(a: RestingGroups | null, b: RestingGroups | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.size !== b.size) return false;
  for (const [key, group] of a) if (b.get(key)?.quantity !== group.quantity) return false;
  return true;
}

export function useLadderOrders(code: SymbolCode, moment: ReplayMoment | null, account: FillAccount | null): RestingGroups | null {
  const events = useReplayDayOrderEvents(code, moment?.date ?? null, account);
  const secondOfDay = moment?.secondOfDay ?? null;
  const next = useMemo(() => (events === null || secondOfDay === null ? null : restingGroupsOf(restingOrdersAt(events, secondOfDay))), [events, secondOfDay]);
  const held = useRef(next);
  if (!sameRestingGroups(held.current, next)) held.current = next;
  return held.current;
}
