import { create } from "zustand";
import type { WindowId } from "../../layout/kinds";
import { onWindowTouch } from "../../stores/activeWindow";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";

const useActiveFrameStore = create<{ lastActive: WindowId }>()(() => ({ lastActive: useSelectionStore.getState().activeCell }));

const markActive = (lastActive: WindowId) => useActiveFrameStore.setState((state) => (state.lastActive === lastActive ? state : { lastActive }));

onWindowTouch(markActive);
useSelectionStore.subscribe((state, previous) => {
  if (state.activeCell !== previous.activeCell) markActive(state.activeCell);
});

export function useIsActiveFrame(id: WindowId): boolean {
  const lastActive = useActiveFrameStore((state) => state.lastActive);
  const stillOpen = useLayoutStore((state) => state.layout.windows.some((window) => window.id === lastActive));
  return useSelectionStore((state) => (stillOpen ? lastActive : state.activeCell) === id);
}
