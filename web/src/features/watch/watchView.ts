import { create } from "zustand";
import type { WindowId } from "../../layout/kinds";
import { DEFAULT_WATCH_VIEW, type WatchArrange, type WatchColumnCount, type WatchView } from "./watchColumns";

export { DEFAULT_WATCH_VIEW, type WatchArrange, type WatchColumnCount, type WatchView };

interface WatchViewState {
  readonly views: Readonly<Record<string, WatchView>>;
}

const useWatchViewStore = create<WatchViewState>()(() => ({ views: {} }));

function isDefaultWatchView(view: WatchView): boolean {
  return view.arrange === DEFAULT_WATCH_VIEW.arrange && view.columns === DEFAULT_WATCH_VIEW.columns;
}

export function getWindowWatchView(windowId: WindowId | null): WatchView {
  if (windowId === null) return DEFAULT_WATCH_VIEW;
  return useWatchViewStore.getState().views[windowId] ?? DEFAULT_WATCH_VIEW;
}

export function useWindowWatchView(windowId: WindowId | null): WatchView {
  return useWatchViewStore((state) => (windowId === null ? DEFAULT_WATCH_VIEW : (state.views[windowId] ?? DEFAULT_WATCH_VIEW)));
}

export function setWindowWatchView(windowId: WindowId | null, view: WatchView): void {
  if (windowId === null) return;
  useWatchViewStore.setState((state) => {
    const current = state.views[windowId] ?? DEFAULT_WATCH_VIEW;
    if (current.arrange === view.arrange && current.columns === view.columns) return state;
    if (isDefaultWatchView(view)) {
      if (!(windowId in state.views)) return state;
      const next = { ...state.views };
      delete next[windowId];
      return { views: next };
    }
    return { views: { ...state.views, [windowId]: view } };
  });
}

export function setWindowWatchColumns(windowId: WindowId | null, columns: WatchColumnCount): void {
  const current = getWindowWatchView(windowId);
  setWindowWatchView(windowId, { ...current, columns });
}

export function resetWindowWatchViews(): void {
  useWatchViewStore.setState({ views: {} });
}
