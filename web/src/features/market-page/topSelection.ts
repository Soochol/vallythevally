import { useCallback, useState } from "react";
import { TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import type { FuturesAutoSession, FuturesSessionKind } from "./futuresModel";

export interface FuturesSessionOverride {
  readonly picked: FuturesSessionKind;
  readonly autoAnchor: string;
}

export interface TopSelection {
  readonly lines: ReadonlySet<ToggleLine>;
  readonly futuresSessionOverride: FuturesSessionOverride | null;
}

export const initialTopSelection = (): TopSelection => ({
  lines: new Set(),
  futuresSessionOverride: null,
});

export function withLineToggled(state: TopSelection, line: ToggleLine): TopSelection {
  const lines = new Set(state.lines);
  if (!lines.delete(line)) lines.add(line);
  return { ...state, lines };
}

export function withFuturesSession(
  state: TopSelection,
  picked: FuturesSessionKind,
  autoAnchor: string,
): TopSelection {
  const current = state.futuresSessionOverride;
  if (current !== null && current.picked === picked && current.autoAnchor === autoAnchor) return state;
  return { ...state, futuresSessionOverride: { picked, autoAnchor } };
}

export function effectiveFuturesSession(
  override: FuturesSessionOverride | null,
  auto: FuturesAutoSession,
): FuturesSessionKind {
  return override !== null && override.autoAnchor === auto.anchor ? override.picked : auto.kind;
}

export const shownToggleLines = (state: TopSelection): readonly ToggleLine[] => TOGGLE_LINES.filter((line) => state.lines.has(line));

export interface TopSelectionControls extends TopSelection {
  toggleLine: (line: ToggleLine) => void;
  selectFuturesSession: (picked: FuturesSessionKind, autoAnchor: string) => void;
}

export function useTopSelection(): TopSelectionControls {
  const [state, setState] = useState(initialTopSelection);
  const toggleLine = useCallback((line: ToggleLine) => setState((current) => withLineToggled(current, line)), []);
  const selectFuturesSession = useCallback(
    (picked: FuturesSessionKind, autoAnchor: string) =>
      setState((current) => withFuturesSession(current, picked, autoAnchor)),
    [],
  );
  return { ...state, toggleLine, selectFuturesSession };
}
