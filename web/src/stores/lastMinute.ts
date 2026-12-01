import type { Period } from "../api/generated/Period";
import { isMinutePeriod } from "../lib/symbol";
import { chartWindow, chartWindows, useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";
import { useUiStore } from "./ui";

export function followLastMinute(): () => void {
  const rememberPeriod = (period: Period) => {
    if (isMinutePeriod(period)) useUiStore.getState().setLastMinute(period);
  };
  const rememberActive = () => {
    const { activeCell } = useSelectionStore.getState();
    rememberPeriod(chartWindow(useLayoutStore.getState().layout, activeCell).period);
  };
  rememberActive();
  const stopLayout = useLayoutStore.subscribe((s, prev) => {
    if (s.layout === prev.layout) return;
    const { hoveredCell } = useSelectionStore.getState();
    if (hoveredCell === null) {
      rememberActive();
      return;
    }
    const before = chartWindows(prev.layout).find((c) => c.id === hoveredCell);
    const after = chartWindows(s.layout).find((c) => c.id === hoveredCell);
    if (before && after && before.period !== after.period) rememberPeriod(after.period);
  });
  const stopSelection = useSelectionStore.subscribe((s, prev) => s.activeCell !== prev.activeCell && rememberActive());
  return () => {
    stopLayout();
    stopSelection();
  };
}
