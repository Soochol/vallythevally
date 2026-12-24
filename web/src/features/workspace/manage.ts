import type { DuplicateRefusal } from "../../layout/duplicate";
import { MAX_WINDOWS, WINDOW_KINDS, type WindowId, type WindowIdentity, type WindowKind } from "../../layout/kinds";
import { touchWindow } from "../../stores/activeWindow";
import { chartWindows, type DockRoom, useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { currentDockGap } from "./size";
import { focusAfterClose } from "./focus";

export const WINDOW_LIMIT_REASON = `창은 ${MAX_WINDOWS}개까지 둘 수 있습니다`;
const kindLimitReason = (kind: WindowKind) => `${WINDOW_KINDS[kind].name} 창은 ${WINDOW_KINDS[kind].maxCount}개까지 둘 수 있습니다`;
export const CHART_LIMIT_REASON = kindLimitReason("chart");

export function duplicateReason(refusal: DuplicateRefusal): string {
  return refusal.kind === "kind-full" ? kindLimitReason(refusal.windowKind) : WINDOW_LIMIT_REASON;
}

export function blockedReason(kind: WindowKind, windows: readonly WindowIdentity[]): string | null {
  if (kind === "chart" && windows.filter((window) => window.kind === "chart").length >= WINDOW_KINDS.chart.maxCount) return CHART_LIMIT_REASON;
  return windows.length >= MAX_WINDOWS ? WINDOW_LIMIT_REASON : null;
}

export function workspaceRoom(): DockRoom | null {
  const area = useLayoutStore.getState().workspaceArea;
  return area ? { area, gap: currentDockGap() } : null;
}

export function addWindow(kind: WindowKind, room: DockRoom | null, targetGroup?: string): WindowId | null {
  const activeWindow = useSelectionStore.getState().activeCell;
  if (kind !== "chart") {
    const id = useLayoutStore.getState().openWindow(kind, targetGroup, { activeWindow });
    if (id) touchWindow(id);
    return id;
  }
  const id = useLayoutStore.getState().addChart(activeWindow, room, targetGroup);
  if (id) {
    useSelectionStore.getState().setActiveCell(id);
    touchWindow(id);
  }
  return id;
}

export function latestArrangementUndo(): ToastUndo {
  const latest = () => useLayoutStore.getState().steps.at(-1)?.id;
  const step = latest();
  const available = () => step !== undefined && latest() === step;
  return {
    available,
    run: () => { if (available()) useLayoutStore.getState().undoArrangement(); },
  };
}

export function closeWindow(id: WindowId, name: string): boolean {
  const state = useLayoutStore.getState();
  const selection = useSelectionStore.getState();
  const focusedHeader = globalThis.document?.activeElement?.closest<HTMLElement>("[data-window-header]")?.dataset.windowHeader === id;
  const replacement = selection.activeCell === id ? chartWindows(state.layout).find((window) => window.id !== id)?.id : undefined;
  if (!state.closeWindow(id, replacement)) return false;
  if (replacement) selection.setActiveCell(replacement);
  if (focusedHeader) requestAnimationFrame(() => {
    if (useLayoutStore.getState().session !== state.session) return;
    if (document.activeElement !== document.body) return;
    focusAfterClose(replacement ?? useSelectionStore.getState().activeCell);
  });
  selection.showToast(`${name} 창을 닫았습니다`, latestArrangementUndo());
  return true;
}
