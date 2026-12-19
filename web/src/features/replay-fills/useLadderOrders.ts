import { useEffect, useMemo, useRef, useState } from "react";
import type { OrderEvent } from "../../api/generated/contract/OrderEvent";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { fillWindowSeconds } from "../../journal/replayFills";
import { filledDisappearedOrders, type RestingOrder, restingOrdersAt } from "../../journal/replayOrders";
import type { GroupReplay } from "../../stores/replay";
import { groupKey, type PriceGroup } from "../order/orderRules";
import { FILL_GHOST_MS } from "../order/useFilledGhosts";
import { replaySpeedOf } from "../tick-replay/scope";
import { type FillAccount, type ReplayMoment, useReplayDayOrderEvents } from "./useReplayFills";

export type RestingGroups = ReadonlyMap<string, PriceGroup>;

export type ReplayGhostGate =
  | { readonly kind: "off" }
  | { readonly kind: "tick"; readonly seekSeq: number | null; readonly maxStepSeconds: number };

export const REPLAY_GHOST_GATE_OFF: ReplayGhostGate = { kind: "off" };

export function replayGhostGateOf(replay: GroupReplay | null): ReplayGhostGate {
  if (replay?.phase.kind !== "tick") return REPLAY_GHOST_GATE_OFF;
  return {
    kind: "tick",
    seekSeq: replay.phase.control.seekSeq ?? null,
    maxStepSeconds: fillWindowSeconds(replaySpeedOf(replay)),
  };
}

export interface LadderOrdersState {
  readonly groups: RestingGroups | null;
  readonly ghosts: RestingGroups;
}

const NO_GHOSTS: RestingGroups = new Map();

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

interface PreviousReplayOrders {
  readonly scopeKey: string;
  readonly secondOfDay: number;
  readonly seekSeq: number | null;
  readonly groups: RestingGroups;
}

export function useReplayFilledGhosts(
  events: readonly OrderEvent[] | null,
  moment: ReplayMoment | null,
  groups: RestingGroups | null,
  gate: ReplayGhostGate,
  scopeKey: string,
): RestingGroups {
  const [ghosts, setGhosts] = useState<RestingGroups>(NO_GHOSTS);
  const previous = useRef<PreviousReplayOrders | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const secondOfDay = moment?.secondOfDay ?? null;
  const gateKind = gate.kind;
  const gateSeekSeq = gate.kind === "tick" ? gate.seekSeq : null;
  const gateMaxStepSeconds = gate.kind === "tick" ? gate.maxStepSeconds : 0;

  useEffect(() => {
    const clearAll = () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
      setGhosts((current) => (current.size === 0 ? current : NO_GHOSTS));
    };

    if (gateKind === "off" || events === null || secondOfDay === null || groups === null) {
      previous.current = null;
      clearAll();
      return;
    }

    const prev = previous.current;
    previous.current = { scopeKey, secondOfDay, seekSeq: gateSeekSeq, groups };

    if (prev === null || prev.scopeKey !== scopeKey) {
      clearAll();
      return;
    }

    const delta = secondOfDay - prev.secondOfDay;
    if (prev.seekSeq !== null && gateSeekSeq !== null) {
      if (gateSeekSeq !== prev.seekSeq || delta < 0) {
        clearAll();
        return;
      }
      if (delta === 0) return;
    } else {
      if (delta < 0 || delta > gateMaxStepSeconds) {
        clearAll();
        return;
      }
      if (delta === 0) return;
    }

    const disappeared = restingGroupsOf(filledDisappearedOrders(events, prev.secondOfDay, secondOfDay));
    const born = new Map<string, PriceGroup>();
    for (const [key, group] of disappeared) {
      if (prev.groups.has(key) && !groups.has(key)) born.set(key, group);
    }

    const overlappingKeys: string[] = [];
    for (const key of timers.current.keys()) {
      if (groups.has(key)) {
        clearTimeout(timers.current.get(key));
        timers.current.delete(key);
        overlappingKeys.push(key);
      }
    }

    if (born.size === 0 && overlappingKeys.length === 0) return;

    setGhosts((current) => {
      const next = new Map(current);
      for (const key of overlappingKeys) next.delete(key);
      for (const [key, group] of born) next.set(key, group);
      return next.size === 0 ? NO_GHOSTS : next;
    });

    for (const key of born.keys()) {
      clearTimeout(timers.current.get(key));
      timers.current.set(key, setTimeout(() => {
        timers.current.delete(key);
        setGhosts((current) => {
          if (!current.has(key)) return current;
          const rest = new Map(current);
          rest.delete(key);
          return rest.size === 0 ? NO_GHOSTS : rest;
        });
      }, FILL_GHOST_MS));
    }
  }, [events, secondOfDay, groups, gateKind, gateSeekSeq, gateMaxStepSeconds, scopeKey]);

  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);

  return ghosts;
}

export function useLadderOrders(
  code: SymbolCode,
  moment: ReplayMoment | null,
  account: FillAccount | null,
  gate: ReplayGhostGate,
): LadderOrdersState {
  const events = useReplayDayOrderEvents(code, moment?.date ?? null, account);
  const secondOfDay = moment?.secondOfDay ?? null;
  const next = useMemo(() => (events === null || secondOfDay === null ? null : restingGroupsOf(restingOrdersAt(events, secondOfDay))), [events, secondOfDay]);
  const held = useRef(next);
  if (!sameRestingGroups(held.current, next)) held.current = next;
  const groups = held.current;
  const scopeKey = moment === null || account === null ? "" : `${code}|${account.ref}|${moment.date}`;
  const ghosts = useReplayFilledGhosts(events, moment, groups, gate, scopeKey);
  return useMemo(() => ({ groups, ghosts }), [groups, ghosts]);
}
