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
    if (s.session !== prev.session) {
      rememberActive();
      return;
    }
    if (s.layout.windows === prev.layout.windows) return;
    const beforeById = new Map(chartWindows(prev.layout).map((c) => [c.id, c.period]));
    for (const after of chartWindows(s.layout)) {
      const before = beforeById.get(after.id);
      if (before !== undefined && before !== after.period) {
        rememberPeriod(after.period);
        return;
      }
    }
  });
  const stopSelection = useSelectionStore.subscribe((s, prev) => s.activeCell !== prev.activeCell && rememberActive());
  return () => {
    stopLayout();
    stopSelection();
  };
}
