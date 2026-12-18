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

export function restingOrdersAt(events: readonly OrderEvent[], secondOfDay: number): readonly RestingOrder[] {
  const tallies = new Map<string, OrderTally>();
  for (const event of events) {
    if (kstSecondOfDay(event.atMs) > secondOfDay) continue;
    const tally = tallies.get(event.orderNo) ?? { side: event.side, price: 0, placed: 0, gone: 0 };
    const { change } = event;
    tallies.set(event.orderNo, change.type === "placed" ? { ...tally, price: change.price, placed: tally.placed + change.quantity } : { ...tally, gone: tally.gone + change.quantity });
  }
  return [...tallies].flatMap(([orderNo, tally]) => (tally.placed > tally.gone ? [{ orderNo, side: tally.side, price: tally.price, quantity: tally.placed - tally.gone }] : []));
}
