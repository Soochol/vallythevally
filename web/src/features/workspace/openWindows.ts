import { useMemo } from "react";
import { useSymbolInfos } from "../../api/queries";
import { fitCanvas, isAlwaysOnTop, rectsForArea, toggleAlwaysOnTop } from "../../layout/canvas/arrange";
import { floatOfWindow } from "../../layout/dock/floats";
import { groupOfWindow } from "../../layout/dock/tree";
import type { WindowId, WindowKind } from "../../layout/kinds";
import type { Area } from "../../layout/canvas/geometry";
import type { CanvasPlacement, DockPlacement, Rect } from "../../layout/placement";
import { PERIOD_LABEL } from "../../lib/symbol";
import { touchWindow } from "../../stores/activeWindow";
import { fittedDock, linkedWindowSymbol, windowName, windowRefs, useLayoutStore, type EditableLayout, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore, useLadderDensity } from "../../stores/ui";
import { releaseMaximization } from "./canvasRelease";
import { focusWithoutActivation } from "./focus";
import { matchesWindowKind } from "./windowPalette";

export const COVERED_WARNING_FRACTION = 0.5;
const FULLY_COVERED_FRACTION = 0.99;
const PULSE_MS = 600;

export type OpenWindowStatus = "front" | "clear" | "partial" | "covered" | "tab-hidden" | "tab-shown";

export type OpenWindowRow = {
  id: WindowId;
  kind: WindowKind;
  name: string;
  link: WindowState["link"];
  alwaysOnTop: boolean;
  status: OpenWindowStatus;
  coveredFraction: number;
};

export type OpenWindowsView = {
  mode: "canvas" | "dock";
  rows: readonly OpenWindowRow[];
  warnedCount: number;
};

function clip(rect: Rect, over: Rect): Rect | null {
  const x = Math.max(rect.x, over.x);
  const y = Math.max(rect.y, over.y);
  const right = Math.min(rect.x + rect.w, over.x + over.w);
  const bottom = Math.min(rect.y + rect.h, over.y + over.h);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

function unionArea(rects: readonly Rect[]): number {
  if (rects.length === 0) return 0;
  const xs = [...new Set(rects.flatMap((r) => [r.x, r.x + r.w]))].sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const left = xs[i]!;
    const right = xs[i + 1]!;
    const spans = rects
      .filter((r) => r.x <= left && r.x + r.w >= right)
      .map((r): [number, number] => [r.y, r.y + r.h])
      .sort((a, b) => a[0] - b[0]);
    let covered = 0;
    let end = -Infinity;
    for (const [from, to] of spans) {
      const start = Math.max(from, end);
      if (to > start) covered += to - start;
      end = Math.max(end, to);
    }
    total += covered * (right - left);
  }
  return total;
}

export function coveredFraction(rect: Rect, above: readonly Rect[]): number {
  const area = rect.w * rect.h;
  if (area <= 0) return 0;
  const clipped = above.flatMap((over) => clip(rect, over) ?? []);
  return Math.min(1, unionArea(clipped) / area);
}

function statusOf(fraction: number, front: boolean): OpenWindowStatus {
  if (fraction >= FULLY_COVERED_FRACTION) return "covered";
  if (fraction > 0) return "partial";
  return front ? "front" : "clear";
}

type CanvasInput = { layout: EditableLayout; placement: CanvasPlacement | null; area: Area; density: ReturnType<typeof useLadderDensity> };

export function describeCanvasWindows({ layout, placement, area, density }: CanvasInput): OpenWindowsView {
  const refs = windowRefs(layout.windows, density);
  const fitted = fitCanvas(placement, refs, area);
  const rects = rectsForArea(fitted, refs, area);
  const layerOf = new Map(fitted.order.map((id, index) => [id, index]));
  const topId = fitted.order.at(-1);
  const rows = layout.windows.map((window): OpenWindowRow => {
    const rect = rects[window.id];
    const layer = layerOf.get(window.id) ?? 0;
    const above = fitted.order.slice(layer + 1).flatMap((id) => rects[id] ?? []);
    const fraction = rect ? coveredFraction(rect, above) : 0;
    return {
      id: window.id,
      kind: window.kind,
      name: windowName(layout.windows, window),
      link: window.link,
      alwaysOnTop: isAlwaysOnTop(fitted, window.id),
      status: statusOf(fraction, window.id === topId),
      coveredFraction: fraction,
    };
  });
  return { mode: "canvas", rows, warnedCount: rows.filter((row) => row.coveredFraction >= COVERED_WARNING_FRACTION).length };
}

export function describeDockWindows(layout: EditableLayout, dock: DockPlacement): OpenWindowsView {
  const rows = layout.windows.map((window): OpenWindowRow => {
    const group = groupOfWindow(dock.root, window.id);
    const float = group ? null : floatOfWindow(dock, window.id);
    const hidden = (group && group.active !== window.id) || (float && float.active !== window.id);
    return {
      id: window.id,
      kind: window.kind,
      name: windowName(layout.windows, window),
      link: window.link,
      alwaysOnTop: false,
      status: hidden ? "tab-hidden" : "tab-shown",
      coveredFraction: 0,
    };
  });
  return { mode: "dock", rows, warnedCount: 0 };
}

export function useOpenWindows(): OpenWindowsView {
  const layout = useLayoutStore((s) => s.layout);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const canvasMode = useUiStore((s) => s.prefs.placementMode === "canvas");
  const density = useLadderDensity();
  return useMemo(
    () => canvasMode && canvasArea
      ? describeCanvasWindows({ layout, placement: layout.placement.canvas, area: canvasArea, density })
      : describeDockWindows(layout, fittedDock(layout)),
    [layout, canvasArea, canvasMode, density],
  );
}

export function useOpenWindowDetails(rows: readonly OpenWindowRow[], enabled: boolean): ReadonlyMap<WindowId, string> {
  const layout = useLayoutStore((s) => s.layout);
  const groupSymbols = useLayoutStore((s) => s.groupSymbols);
  const activeCell = useSelectionStore((s) => s.activeCell);
  const symbols = useMemo(
    () => enabled ? new Map(rows.map((row) => [row.id, linkedWindowSymbol(layout, row.id, activeCell, groupSymbols)])) : new Map<WindowId, string | null>(),
    [rows, layout, activeCell, groupSymbols, enabled],
  );
  const infos = useSymbolInfos([...new Set([...symbols.values()].flatMap((code) => code ?? []))]);
  return useMemo(() => {
    const names = new Map(infos.map((info) => [info.code, info.name]));
    return new Map(rows.map((row) => {
      const code = symbols.get(row.id) ?? null;
      const window = layout.windows.find((w) => w.id === row.id);
      const period = window?.kind === "chart" ? PERIOD_LABEL[window.period] : null;
      const parts = [code ? (names.get(code) ?? code) : null, period].filter((part) => part !== null);
      return [row.id, parts.join(" · ")];
    }));
  }, [rows, symbols, infos, layout.windows]);
}

export function statusLabel(row: OpenWindowRow): string | null {
  switch (row.status) {
    case "front": return "맨 위";
    case "covered": return "완전히 가려짐";
    case "partial": return "일부 가려짐";
    case "tab-hidden": return "탭에 숨음";
    default: return null;
  }
}

export function openWindowsLabel(view: OpenWindowsView): string {
  return view.warnedCount > 0 ? `열린 창 ${view.rows.length}, 가려진 창 ${view.warnedCount}` : `열린 창 ${view.rows.length}`;
}

export const stepsAside = (row: OpenWindowRow): boolean =>
  row.status === "tab-hidden" || row.coveredFraction >= COVERED_WARNING_FRACTION;

export function matchesOpenWindow(row: OpenWindowRow, detail: string, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (query === "") return true;
  return matchesWindowKind(row.kind, query) || row.name.toLowerCase().includes(query) || detail.toLowerCase().includes(query);
}

export function pulseFrame(id: WindowId) {
  requestAnimationFrame(() => {
    const frame = document.querySelector<HTMLElement>(`[data-canvas-window="${id}"], [data-dock-float="${id}"]`)
      ?? document.querySelector<HTMLElement>(`[data-dock-window="${id}"]`);
    if (!frame) return;
    frame.dataset.pulse = "";
    setTimeout(() => { delete frame.dataset.pulse; }, PULSE_MS);
  });
}

function focusTarget(id: WindowId): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-window-header="${id}"]`) ?? document.getElementById(`window-tab-${id}`);
}

function pinnedWindowCovers(state: ReturnType<typeof useLayoutStore.getState>, id: WindowId): boolean {
  const placement = state.layout.placement.canvas;
  const area = state.canvasArea;
  if (!placement || !area || useUiStore.getState().prefs.placementMode !== "canvas" || isAlwaysOnTop(placement, id)) return false;
  const refs = windowRefs(state.layout.windows);
  const fitted = fitCanvas(placement, refs, area);
  const rects = rectsForArea(fitted, refs, area);
  const own = rects[id];
  if (!own) return false;
  return (fitted.alwaysOnTop ?? []).some((pinned) => {
    const rect = rects[pinned];
    return rect !== undefined && clip(own, rect) !== null;
  });
}

export function focusOpenWindow(id: WindowId): string | null {
  const state = useLayoutStore.getState();
  const window = state.layout.windows.find((w) => w.id === id);
  if (!window) return null;
  releaseMaximization();
  const underPinned = pinnedWindowCovers(state, id);
  state.selectTab(id);
  touchWindow(id);
  if (window.kind === "chart") useSelectionStore.getState().setActiveCell(id);
  requestAnimationFrame(() => focusWithoutActivation(focusTarget(id)));
  pulseFrame(id);
  if (underPinned) {
    const name = windowName(state.layout.windows, window);
    const message = `${name} 맨 위로 (항상 위 창 아래)`;
    useSelectionStore.getState().showToast(message);
    return message;
  }
  return null;
}

export function toggleOpenWindowPin(id: WindowId) {
  const state = useLayoutStore.getState();
  const expected = state.layout.placement.canvas;
  if (!expected) return;
  state.commitCanvas({ session: state.session, expected, next: toggleAlwaysOnTop(expected, id) });
}

