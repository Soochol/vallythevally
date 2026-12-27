import { create } from "zustand";
import type { IndicatorRing } from "../../stores/indicatorAlerts";
import type { RungAlert } from "../../stores/priceAlerts";

export interface PriceRinging {
  readonly kind: "price";
  readonly alert: RungAlert;
  readonly trail: readonly number[];
}

export interface IndicatorRinging {
  readonly kind: "indicator";
  readonly ring: IndicatorRing;
}

export type Ringing = PriceRinging | IndicatorRinging;

export const useRingingStore = create<{ readonly queue: readonly Ringing[] }>()(() => ({ queue: [] }));

export const pushRinging = (...ringings: readonly Ringing[]): void => useRingingStore.setState(({ queue }) => ({ queue: [...queue, ...ringings] }));

export const clearRinging = (): void => {
  if (useRingingStore.getState().queue.length > 0) useRingingStore.setState({ queue: [] });
};
