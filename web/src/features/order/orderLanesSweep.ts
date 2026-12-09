import type { OrderSide } from "../../api/generated/OrderSide";
import type { PlaceHandOver } from "../../gateway/orders";
import type { PriceKey } from "./orderRules";
import { type OrderStatus, statusOfCancelSweep } from "./statusText";

export type SweepOutcome =
  | { readonly kind: "cancelled" | "gone" | "filled"; readonly orderNo: string }
  | { readonly kind: "unsent" | "unknownPlace" | "unknownCancel" }
  | { readonly kind: "refused"; readonly status: OrderStatus };

export interface SweepTally {
  readonly done: number;
  readonly total: number;
  readonly cancelled: number;
  readonly gone: number;
  readonly filled: number;
  readonly unsent: number;
  readonly unknownPlaces: number;
  readonly unknownCancels: number;
  readonly refusal: OrderStatus | null;
}

export interface CancelSweep {
  batchId: string;
  expect(units: number): void;
  settle(units: number, outcomes: readonly SweepOutcome[]): void;
  status(): OrderStatus;
}

export function createCancelSweep(): CancelSweep {
  const orderNos = { cancelled: new Set<string>(), gone: new Set<string>(), filled: new Set<string>() };
  const counts = { unsent: 0, unknownPlace: 0, unknownCancel: 0 };
  let total = 0;
  let done = 0;
  let refusal: OrderStatus | null = null;
  return {
    batchId: "",
    expect(units) {
      total += units;
    },
    settle(units, outcomes) {
      done += units;
      for (const outcome of outcomes) {
        if (outcome.kind === "refused") refusal = outcome.status;
        else if ("orderNo" in outcome) orderNos[outcome.kind].add(outcome.orderNo);
        else counts[outcome.kind] += 1;
      }
    },
    status: () =>
      statusOfCancelSweep({
        done,
        total,
        cancelled: orderNos.cancelled.size,
        gone: orderNos.gone.size,
        filled: orderNos.filled.size,
        unsent: counts.unsent,
        unknownPlaces: counts.unknownPlace,
        unknownCancels: counts.unknownCancel,
        refusal,
      }),
  };
}

export interface PlaceSpot {
  readonly account: string | null;
  readonly code: string;
  readonly side: OrderSide;
  readonly price: number;
}

export interface PlaceFlight extends PlaceHandOver {
  readonly sweep: CancelSweep | null;
  ask(sweep: CancelSweep): void;
  land(): void;
}

export interface PlaceFlights {
  open(spot: PlaceSpot): PlaceFlight;
  unswept(account: string | null, code: string, targets: readonly PriceKey[]): readonly PlaceFlight[];
}

export function createPlaceFlights(): PlaceFlights {
  const flying = new Map<PlaceFlight, PlaceSpot>();
  return {
    open(spot) {
      let sweep: CancelSweep | null = null;
      let withdraw: (() => void) | null = null;
      const flight: PlaceFlight = {
        get sweep() {
          return sweep;
        },
        withdrawn: () => sweep !== null,
        handedOver(recall) {
          withdraw = recall;
          if (sweep !== null) recall();
        },
        ask(next) {
          sweep = next;
          withdraw?.();
        },
        land() {
          flying.delete(flight);
        },
      };
      flying.set(flight, spot);
      return flight;
    },
    unswept: (account, code, targets) =>
      [...flying].flatMap(([flight, spot]) =>
        flight.sweep === null && spot.account === account && spot.code === code && targets.some((at) => at.side === spot.side && at.price === spot.price) ? [flight] : [],
      ),
  };
}

export const placeFlights: PlaceFlights = createPlaceFlights();
