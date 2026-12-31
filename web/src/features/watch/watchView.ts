import { create } from "zustand";
import type { WindowId } from "../../layout/kinds";

export interface WatchView {
  readonly mode: "list" | "overlay";
  readonly groupId: string | null;
}

const LIST_VIEW: WatchView = { mode: "list", groupId: null };

interface WatchViewState {
  readonly views: Readonly<Record<WindowId, WatchView>>;
  show(window: WindowId, view: Partial<WatchView>): void;
}

export const useWatchViewStore = create<WatchViewState>()((set) => ({
  views: {},
  show: (window, view) => set(({ views }) => ({ views: { ...views, [window]: { ...(views[window] ?? LIST_VIEW), ...view } } })),
}));

export const useWatchView = (window: WindowId): WatchView => useWatchViewStore((s) => s.views[window] ?? LIST_VIEW);
