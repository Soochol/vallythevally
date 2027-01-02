import { create } from "zustand";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";

export interface RequestedChartDate {
  readonly symbol: SymbolCode;
  readonly date: KstDate;
}

export const useRequestedDateStore = create<{ readonly request: RequestedChartDate | null }>()(() => ({ request: null }));

export const requestChartDate = (request: RequestedChartDate) => useRequestedDateStore.setState({ request });

export const clearRequestedDate = () => useRequestedDateStore.setState({ request: null });
