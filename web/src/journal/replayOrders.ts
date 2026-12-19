import type { Broker } from "../api/generated/Broker";
import type { OrderEvent } from "../api/generated/contract/OrderEvent";
import type { OrderSide } from "../api/generated/OrderSide";
import type { ReplayFill } from "./replayFills";

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;

export interface RestingOrder {
  readonly orderNo: string;
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
}

export const servesOrderEvents = (broker: Broker): boolean => broker === "kiwoom";

export const kstSecondOfDay = (atMs: number): number => (Math.floor(atMs / 1000) + KST_OFFSET_SECONDS) % DAY_SECONDS;

export function eventsOfSymbol(events: readonly OrderEvent[], code: string): readonly OrderEvent[] {
  return events.filter((event) => event.symbol === code);
}

export function fillsOfEvents(events: readonly OrderEvent[]): readonly ReplayFill[] {
  return events.flatMap((event) =>
    event.change.type === "filled" ? [{ side: event.side, quantity: event.change.quantity, price: event.change.price, secondOfDay: kstSecondOfDay(event.atMs) }] : [],
  );
}

const boughtAndSold = (fills: readonly ReplayFill[]): readonly [number, number] =>
  fills.reduce<readonly [number, number]>(([bought, sold], fill) => (fill.side === "buy" ? [bought + fill.quantity, sold] : [bought, sold + fill.quantity]), [0, 0]);

export function replayFillsOf(events: readonly OrderEvent[] | null, recorded: readonly ReplayFill[] | null): readonly ReplayFill[] {
  const dated = events === null ? [] : fillsOfEvents(events);
  if (dated.length === 0) return recorded ?? [];
  if (recorded === null) return dated;
  const [datedBought, datedSold] = boughtAndSold(dated);
  const [recordedBought, recordedSold] = boughtAndSold(recorded);
  return datedBought === recordedBought && datedSold === recordedSold ? dated : recorded;
}

interface OrderTally {
  readonly side: OrderSide;
  readonly price: number;
  readonly placed: number;
  readonly gone: number;
}

function applyTallyEvent(tallies: Map<string, OrderTally>, event: OrderEvent): void {
  const tally = tallies.get(event.orderNo) ?? { side: event.side, price: 0, placed: 0, gone: 0 };
  const { change } = event;
  tallies.set(event.orderNo, change.type === "placed" ? { ...tally, price: change.price, placed: tally.placed + change.quantity } : { ...tally, gone: tally.gone + change.quantity });
}

export function restingOrdersAt(events: readonly OrderEvent[], secondOfDay: number): readonly RestingOrder[] {
  const tallies = new Map<string, OrderTally>();
  for (const event of events) {
    if (kstSecondOfDay(event.atMs) > secondOfDay) continue;
    applyTallyEvent(tallies, event);
  }
  return [...tallies].flatMap(([orderNo, tally]) => (tally.placed > tally.gone ? [{ orderNo, side: tally.side, price: tally.price, quantity: tally.placed - tally.gone }] : []));
}

interface DepletionTrack {
  readonly side: OrderSide;
  price: number;
  remaining: number;
  filled: number;
  depletedByFill: boolean;
}

export function filledDisappearedOrders(events: readonly OrderEvent[], prevSecond: number, nextSecond: number): readonly RestingOrder[] {
  if (nextSecond <= prevSecond) return [];
  const tallies = new Map<string, OrderTally>();
  const stepped: OrderEvent[] = [];
  for (const event of events) {
    const second = kstSecondOfDay(event.atMs);
    if (second <= prevSecond) applyTallyEvent(tallies, event);
    else if (second <= nextSecond) stepped.push(event);
  }
  if (stepped.length === 0) return [];
  stepped.sort((a, b) => a.atMs - b.atMs);
  const tracked = new Map<string, DepletionTrack>();
  for (const [orderNo, tally] of tallies) {
    const remaining = tally.placed - tally.gone;
    if (remaining > 0) tracked.set(orderNo, { side: tally.side, price: tally.price, remaining, filled: 0, depletedByFill: false });
  }
  for (const event of stepped) {
    const state = tracked.get(event.orderNo);
    if (state === undefined) continue;
    const { change } = event;
    if (change.type === "placed") {
      state.price = change.price;
      state.remaining += change.quantity;
      if (state.remaining > 0) state.depletedByFill = false;
    } else if (change.type === "filled") {
      if (state.remaining > 0) {
        state.filled += Math.min(state.remaining, change.quantity);
        state.remaining -= change.quantity;
        if (state.remaining <= 0) state.depletedByFill = true;
      } else {
        state.remaining -= change.quantity;
      }
    } else {
      const wasOpen = state.remaining > 0;
      state.remaining -= change.quantity;
      if (wasOpen && state.remaining <= 0) state.depletedByFill = false;
    }
  }
  const disappeared: RestingOrder[] = [];
  for (const [orderNo, state] of tracked) {
    if (state.remaining <= 0 && state.depletedByFill && state.filled > 0) {
      disappeared.push({ orderNo, side: state.side, price: state.price, quantity: state.filled });
    }
  }
  return disappeared;
}
