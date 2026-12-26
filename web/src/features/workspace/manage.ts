import { LINK_COLORS } from "../../api/linkColors";
import type { DuplicateRefusal } from "../../layout/duplicate";
import { MAX_WINDOWS, WINDOW_KINDS, type WindowId, type WindowIdentity, type WindowKind } from "../../layout/kinds";
import { isTucked, visibleWindows, type TuckRefusal } from "../../layout/tucked";
import { activeWindowId, touchWindow } from "../../stores/activeWindow";
import { useCodeStage } from "../../stores/customIndicatorStage";
import { chartWindows, type DockRoom, type SymbolSetRefusal, type SymbolSetRequest, useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { currentDockGap } from "./size";
import { focusAfterClose } from "./focus";
import { releaseMaximization } from "./canvasRelease";
import { TUCK_LAST_DOCKED, TUCK_LAST_VISIBLE } from "./canvasDrag";

export const WINDOW_LIMIT_REASON = `창은 ${MAX_WINDOWS}개까지 둘 수 있습니다`;
const kindLimitReason = (kind: WindowKind) => `${WINDOW_KINDS[kind].name} 창은 ${WINDOW_KINDS[kind].maxCount}개까지 둘 수 있습니다`;
export const CHART_LIMIT_REASON = kindLimitReason("chart");
const TUCK_REFUSAL: Record<TuckRefusal, string> = {
  "last-visible": TUCK_LAST_VISIBLE,
  "last-docked": TUCK_LAST_DOCKED,
};

export function duplicateReason(refusal: DuplicateRefusal): string {
  return refusal.kind === "kind-full" ? kindLimitReason(refusal.windowKind) : WINDOW_LIMIT_REASON;
}

export function symbolSetReason(refusal: SymbolSetRefusal): string {
  if (refusal.kind === "no-free-link") return `연동 그룹 ${LINK_COLORS.length}개를 모두 쓰고 있습니다`;
  if (refusal.kind === "too-deep") return "창을 더 나눌 수 없어 한 벌을 놓지 못했습니다";
  if (refusal.kind === "nothing-shown") return "한 벌 더 놓을 종목 창이 보이지 않습니다";
  if (refusal.kind === "symbol-not-saved") return `${WINDOW_KINDS[refusal.windowKind].name} 창은 놓은 종목을 저장할 수 없습니다. 같은 그룹 차트를 꺼내거나 더한 뒤 다시 놓으세요`;
  return duplicateReason(refusal);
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

export function tuckWindow(id: WindowId): void {
  const selection = useSelectionStore.getState();
  const refusal = useLayoutStore.getState().tuckWindow(id);
  if (refusal) {
    selection.showToast(TUCK_REFUSAL[refusal], { tone: "warning" });
    return;
  }
  releaseMaximization();
  leaveTuckedWindows();
}

export function leaveTuckedWindows(): void {
  const { layout } = useLayoutStore.getState();
  const selection = useSelectionStore.getState();
  const [chart] = visibleWindows(chartWindows(layout), layout.placement);
  const staged = useCodeStage.getState().windowId;
  const hidden = (id: WindowId) => id !== staged && isTucked(layout.placement, id);
  if (hidden(selection.activeCell) && chart) selection.setActiveCell(chart.id);
  const active = activeWindowId();
  if (active !== null && hidden(active)) touchWindow(useSelectionStore.getState().activeCell);
}

export function untuckWindow(id: WindowId): void {
  releaseMaximization();
  useLayoutStore.getState().untuckWindow(id);
  touchWindow(id);
  if (chartWindows(useLayoutStore.getState().layout).some((window) => window.id === id)) useSelectionStore.getState().setActiveCell(id);
}

export function addSymbolSet(request: Omit<SymbolSetRequest, "activeCell">): void {
  releaseMaximization();
  const selection = useSelectionStore.getState();
  const result = useLayoutStore.getState().addSymbolSet({ ...request, activeCell: selection.activeCell });
  if (result.kind === "refused") selection.showToast(symbolSetReason(result.reason));
  else selection.showToast(`${request.target.name} 창 ${result.added.length}개를 한 벌 더 놓았습니다`, latestArrangementUndo());
}

function headerFocusKeeper(id: WindowId): (successor: WindowId | null) => void {
  const { session } = useLayoutStore.getState();
  const focusedHeader = globalThis.document?.activeElement?.closest<HTMLElement>("[data-window-header]")?.dataset.windowHeader === id;
  return (successor) => {
    if (focusedHeader) requestAnimationFrame(() => {
      if (useLayoutStore.getState().session !== session) return;
      if (document.activeElement !== document.body) return;
      focusAfterClose(successor ?? useSelectionStore.getState().activeCell);
    });
  };
}

export function closeFromHeader(id: WindowId, name: string, wholeSet: boolean): boolean {
  if (!wholeSet) return closeWindow(id, name);
  const selection = useSelectionStore.getState();
  const keepFocus = headerFocusKeeper(id);
  const result = useLayoutStore.getState().closeSymbolSet(id, selection.activeCell);
  if (result.kind === "not-a-set") return closeWindow(id, name);
  if (result.kind === "refused") {
    selection.showToast(result.reason);
    return false;
  }
  if (result.replacement) selection.setActiveCell(result.replacement);
  keepFocus(result.replacement);
  selection.showToast("한 벌을 닫았습니다", latestArrangementUndo());
  return true;
}

export function closeWindow(id: WindowId, name: string): boolean {
  const state = useLayoutStore.getState();
  const selection = useSelectionStore.getState();
  const keepFocus = headerFocusKeeper(id);
  const others = chartWindows(state.layout).filter((window) => window.id !== id);
  const replacement = selection.activeCell === id ? (visibleWindows(others, state.layout.placement)[0] ?? others[0])?.id : undefined;
  if (!state.closeWindow(id, replacement)) return false;
  if (replacement) selection.setActiveCell(replacement);
  keepFocus(replacement ?? null);
  selection.showToast(`${name} 창을 닫았습니다`, latestArrangementUndo());
  return true;
}
