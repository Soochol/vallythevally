import type { OrderSide } from "../../api/generated/OrderSide";
import type { PlaceHandOver } from "../../orders/orders";
import { bookPriceOf, type PriceKey } from "./orderRules";
import { type OrderStatus, RETRY_LABEL, statusOfCancelSweep } from "./statusText";

export type SweepRetry = (sweep: CancelSweep) => void;

export type SweepOutcome =
  | { readonly kind: "cancelled" | "gone" | "filled"; readonly orderNo: string }
  | { readonly kind: "unsent" | "unknownPlace" }
  | { readonly kind: "unknownCancel"; readonly retry?: SweepRetry }
  | { readonly kind: "refused"; readonly status: OrderStatus; readonly retry?: SweepRetry };

export interface CancelSweep {
  readonly batchId: string;
  expect(units: number): void;
  settle(units: number, outcomes: readonly SweepOutcome[]): void;
  status(): OrderStatus;
  watch(listener: () => void): void;
}

export function createCancelSweep(batchId: string, retryLabel: string = RETRY_LABEL, onRenewed?: (renewed: CancelSweep) => void): CancelSweep {
  const orderNos = { cancelled: new Set<string>(), gone: new Set<string>(), filled: new Set<string>() };
  const counts = { unsent: 0, unknownPlace: 0, unknownCancel: 0 };
  const listeners: (() => void)[] = [];
  let total = 0;
  let done = 0;
  let refusal: OrderStatus | null = null;
  const retries: SweepRetry[] = [];
  const record = (kind: "cancelled" | "gone" | "filled", orderNo: string) => {
    if (kind === "cancelled") {
      orderNos.gone.delete(orderNo);
      orderNos.filled.delete(orderNo);
    } else if (orderNos.cancelled.has(orderNo)) {
      return;
    }
    orderNos[kind].add(orderNo);
  };
  const retryAction = (): OrderStatus["action"] | null => {
    if (retries.length === 0) return null;
    return {
      label: retryLabel,
      run: () => {
        const pending = retries.splice(0);
        if (pending.length === 0) return;
        const renewed = createCancelSweep(batchId, retryLabel, onRenewed);
        for (const retry of pending) retry(renewed);
        onRenewed?.(renewed);
      },
    };
  };
  const status = (): OrderStatus =>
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
      retry: retryAction(),
    });
  return {
    batchId,
    expect(units) {
      total += units;
    },
    settle(units, outcomes) {
      done += units;
      for (const outcome of outcomes) {
        if (outcome.kind === "refused") refusal = outcome.status;
        else if ("orderNo" in outcome) record(outcome.kind, outcome.orderNo);
        else counts[outcome.kind] += 1;
        if ("retry" in outcome && outcome.retry !== undefined) retries.push(outcome.retry);
      }
      for (const listener of listeners) listener();
    },
    status,
    watch(listener) {
      listeners.push(listener);
    },
  };
}

export interface PlaceSpot {
  readonly account: string | null;
  readonly code: string;
  readonly side: OrderSide;
  readonly price: number;
  readonly stopPrice?: number;
}

type FlightStage =
  | { readonly kind: "waiting" }
  | { readonly kind: "handedOver"; readonly recall: () => void }
  | { readonly kind: "landed" };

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
      let stage: FlightStage = { kind: "waiting" };
      const flight: PlaceFlight = {
        get sweep() {
          return sweep;
        },
        withdrawn: () => sweep !== null,
        handedOver(recall) {
          stage = { kind: "handedOver", recall };
          if (sweep !== null) recall();
        },
        ask(next) {
          sweep = next;
          if (stage.kind === "handedOver") stage.recall();
        },
        land() {
          stage = { kind: "landed" };
          flying.delete(flight);
        },
      };
      flying.set(flight, spot);
      return flight;
    },
    unswept: (account, code, targets) =>
      [...flying].flatMap(([flight, spot]) =>
        flight.sweep === null && spot.account === account && spot.code === code && targets.some((at) => at.side === spot.side && at.price === bookPriceOf(spot) && (at.stop === true) === (spot.stopPrice !== undefined)) ? [flight] : [],
      ),
  };
}

export const placeFlights: PlaceFlights = createPlaceFlights();
