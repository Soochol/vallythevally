import { create } from "zustand";
import type { WindowId } from "../layout/kinds";
import { useCommPanelStore } from "./commPanel";
import { useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";

export type CustomCodeTarget =
  | { kind: "new"; cellId: WindowId }
  | { kind: "mine"; indicatorId: string; configId: string | null; cellId: WindowId }
  | { kind: "builtin"; configId: string; cellId: WindowId; draft?: string };

export const REOPEN_CODE_KEY = "vally:code-panel-reopen";

function hasReopenMarker(): boolean {
  try {
    return sessionStorage.getItem(REOPEN_CODE_KEY) !== null;
  } catch {
    return false;
  }
}

export const useCustomIndicatorPanel = create<{
  target: CustomCodeTarget | null;
  resume: boolean;
  openCode(target: CustomCodeTarget): void;
  close(): void;
}>()((set) => ({
  target: null,
  resume: hasReopenMarker(),
  openCode: (target) => {
    useCommPanelStore.getState().close();
    useSelectionStore.getState().closeChartPop();
    useSelectionStore.getState().closeIndicatorWindow();
    set({ target, resume: false });
  },
  close: () => {
    try {
      sessionStorage.removeItem(REOPEN_CODE_KEY);
    } catch (error) {
      console.warn("코드 판을 다시 열 표시를 지우지 못했습니다", error);
    }
    set({ target: null });
  },
}));

useCommPanelStore.subscribe((state, previous) => {
  if (state.open && !previous.open) useCustomIndicatorPanel.getState().close();
});

useLayoutStore.subscribe((state, previous) => {
  const { target, close } = useCustomIndicatorPanel.getState();
  if (target === null || state.layout === previous.layout) return;
  if (state.layout.id !== previous.layout.id || !state.layout.windows.some((window) => window.id === target.cellId && window.kind === "chart")) close();
});
