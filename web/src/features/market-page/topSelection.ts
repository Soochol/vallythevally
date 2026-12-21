import { useCallback, useState } from "react";
import type { Market } from "../../api/generated/Market";
import { TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import type { FuturesFlowPeriod } from "./futuresModel";

export type TopTarget = Market | "futures";

export interface TopSelection {
  readonly target: TopTarget;
  readonly market: Market;
  readonly lines: ReadonlySet<ToggleLine>;
  readonly futuresPeriod: FuturesFlowPeriod;
}

export const initialTopSelection = (market: Market): TopSelection => ({
  target: market,
  market,
  lines: new Set(),
  futuresPeriod: "today",
});

export function withTarget(state: TopSelection, target: TopTarget): TopSelection {
  if (target === "futures") {
    return state.target === "futures" ? state : { ...state, target: "futures" };
  }
  return state.target === target && state.market === target ? state : { ...state, target, market: target };
}

export const withMarket = (state: TopSelection, market: Market): TopSelection => withTarget(state, market);

export function withLineToggled(state: TopSelection, line: ToggleLine): TopSelection {
  const lines = new Set(state.lines);
  if (!lines.delete(line)) lines.add(line);
  return { ...state, lines };
}

export const withFuturesPeriod = (state: TopSelection, futuresPeriod: FuturesFlowPeriod): TopSelection =>
  state.futuresPeriod === futuresPeriod ? state : { ...state, futuresPeriod };

export const shownToggleLines = (state: TopSelection): readonly ToggleLine[] => TOGGLE_LINES.filter((line) => state.lines.has(line));

export interface TopSelectionControls extends TopSelection {
  selectTarget: (target: TopTarget) => void;
  selectMarket: (market: Market) => void;
  toggleLine: (line: ToggleLine) => void;
  selectFuturesPeriod: (period: FuturesFlowPeriod) => void;
}

export function useTopSelection(initialMarket: Market): TopSelectionControls {
  const [state, setState] = useState(() => initialTopSelection(initialMarket));
  const selectTarget = useCallback((target: TopTarget) => setState((current) => withTarget(current, target)), []);
  const selectMarket = useCallback((market: Market) => setState((current) => withMarket(current, market)), []);
  const toggleLine = useCallback((line: ToggleLine) => setState((current) => withLineToggled(current, line)), []);
  const selectFuturesPeriod = useCallback(
    (period: FuturesFlowPeriod) => setState((current) => withFuturesPeriod(current, period)),
    [],
  );
  return { ...state, selectTarget, selectMarket, toggleLine, selectFuturesPeriod };
}
