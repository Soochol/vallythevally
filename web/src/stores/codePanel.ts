import { create } from "zustand";
import type { WindowId } from "../layout/kinds";
import type { ScriptSpan } from "../wasm/script/script.js";
import { useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";

export type CodeTarget =
  | { kind: "builtin"; configId: string; chart: WindowId; beside: WindowId; draft?: string }
  | { kind: "mine"; indicatorId: string; configId: string | null; chart: WindowId | null; beside: WindowId; reveal?: ScriptSpan }
  | { kind: "new"; chart: WindowId | null; beside: WindowId };

export const placeOf = <Target extends CodeTarget>({ chart, beside }: Target): Pick<Target, "chart" | "beside"> => ({ chart, beside });

export const REOPEN_CODE_KEY = "vally:code-panel-reopen";

function hasReopenMarker(): boolean {
  try {
    return sessionStorage.getItem(REOPEN_CODE_KEY) !== null;
  } catch {
    return false;
  }
}

export const useCodePanel = create<{
  target: CodeTarget | null;
  resume: boolean;
  openCode(target: CodeTarget): void;
  close(): void;
}>()((set) => ({
  target: null,
  resume: hasReopenMarker(),
  openCode: (target) => {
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

useLayoutStore.subscribe((state, previous) => {
  const { target, close } = useCodePanel.getState();
  if (target === null || state.layout === previous.layout) return;
  const { windows, id } = state.layout;
  const besideGone = !windows.some((window) => window.id === target.beside);
  const chartGone = target.chart !== null && !windows.some((window) => window.id === target.chart && window.kind === "chart");
  if (id !== previous.layout.id || besideGone || chartGone) close();
});
