import { create } from "zustand";
import type { RungAlert } from "../../stores/priceAlerts";

export interface Ringing {
  readonly alert: RungAlert;
  readonly trail: readonly number[];
}

export const useRingingStore = create<{ readonly queue: readonly Ringing[] }>()(() => ({ queue: [] }));

export const pushRinging = (ringing: Ringing): void => useRingingStore.setState(({ queue }) => ({ queue: [...queue, ringing] }));

export const clearRinging = (): void => {
  if (useRingingStore.getState().queue.length > 0) useRingingStore.setState({ queue: [] });
};
