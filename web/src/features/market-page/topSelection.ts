import { useCallback, useState } from "react";
import type { Market } from "../../api/generated/Market";
import { TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";

export interface TopSelection {
  readonly market: Market;
  readonly lines: ReadonlySet<ToggleLine>;
}

export const initialTopSelection = (market: Market): TopSelection => ({ market, lines: new Set() });

export const withMarket = (state: TopSelection, market: Market): TopSelection => (state.market === market ? state : { ...state, market });

export function withLineToggled(state: TopSelection, line: ToggleLine): TopSelection {
  const lines = new Set(state.lines);
  if (!lines.delete(line)) lines.add(line);
  return { ...state, lines };
}

export const shownToggleLines = (state: TopSelection): readonly ToggleLine[] => TOGGLE_LINES.filter((line) => state.lines.has(line));

export interface TopSelectionControls extends TopSelection {
  selectMarket: (market: Market) => void;
  toggleLine: (line: ToggleLine) => void;
}

export function useTopSelection(initialMarket: Market): TopSelectionControls {
  const [state, setState] = useState(() => initialTopSelection(initialMarket));
  const selectMarket = useCallback((market: Market) => setState((current) => withMarket(current, market)), []);
  const toggleLine = useCallback((line: ToggleLine) => setState((current) => withLineToggled(current, line)), []);
  return { ...state, selectMarket, toggleLine };
}
