import type { WatchArrange } from "../../api/generated/WatchArrange";
import type { WatchColumnCount } from "../../api/generated/WatchColumnCount";
import type { WatchView } from "../../api/generated/WatchView";
import type { WindowId } from "../../layout/kinds";
import { DEFAULT_WATCH_VIEW, useLayoutStore, type WindowState } from "../../stores/layout";

export { DEFAULT_WATCH_VIEW, type WatchArrange, type WatchColumnCount, type WatchView };

function viewOfWindow(windows: readonly WindowState[], windowId: WindowId | null): WatchView {
  if (windowId === null) return DEFAULT_WATCH_VIEW;
  const win = windows.find((w) => w.id === windowId);
  if (!win || win.kind !== "watchlist" || win.view === undefined) return DEFAULT_WATCH_VIEW;
  return win.view;
}

export function getWindowWatchView(windowId: WindowId | null): WatchView {
  return viewOfWindow(useLayoutStore.getState().layout.windows, windowId);
}

export function useWindowWatchView(windowId: WindowId | null): WatchView {
  return useLayoutStore((state) => viewOfWindow(state.layout.windows, windowId));
}

export function setWindowWatchView(windowId: WindowId | null, view: WatchView): void {
  if (windowId === null) return;
  useLayoutStore.getState().setWindowWatchView(windowId, view);
}

export function setWindowWatchColumns(windowId: WindowId | null, columns: WatchColumnCount): void {
  if (windowId === null) return;
  const current = getWindowWatchView(windowId);
  setWindowWatchView(windowId, { ...current, columns });
}
