import { useMemo } from "react";
import { fitCanvas, isAlwaysOnTop, rectsForArea } from "../../layout/canvas/arrange";
import { floatOfWindow } from "../../layout/dock/floats";
import { groupOfWindow } from "../../layout/dock/tree";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { isTucked, visibleDock } from "../../layout/tucked";
import type { Area } from "../../layout/canvas/geometry";
import type { CanvasPlacement, DockPlacement, Rect } from "../../layout/placement";
import { fittedDock, windowName, windowRefs, useLayoutStore, type EditableLayout, type WindowState } from "../../stores/layout";
import { useUiStore, useLadderDensity } from "../../stores/ui";

const COVERED_WARNING_FRACTION = 0.5;
const FULLY_COVERED_FRACTION = 0.99;
const PULSE_MS = 600;

export type OpenWindowStatus = "front" | "clear" | "partial" | "covered" | "tab-hidden" | "tab-shown" | "tucked";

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
  const { tucked } = layout.placement;
  const fitted = fitCanvas(placement, refs, area, tucked);
  const rects = rectsForArea(fitted, refs, area);
  const shownOrder = fitted.order.filter((id) => !isTucked(layout.placement, id));
  const layerOf = new Map(shownOrder.map((id, index) => [id, index]));
  const topId = shownOrder.at(-1);
  const rows = layout.windows.map((window): OpenWindowRow => {
    const rect = isTucked(layout.placement, window.id) ? undefined : rects[window.id];
    const layer = layerOf.get(window.id) ?? 0;
    const above = shownOrder.slice(layer + 1).flatMap((id) => rects[id] ?? []);
    const fraction = rect ? coveredFraction(rect, above) : 0;
    return {
      id: window.id,
      kind: window.kind,
      name: windowName(layout.windows, window),
      link: window.link,
      alwaysOnTop: isAlwaysOnTop(fitted, window.id),
      status: isTucked(layout.placement, window.id) ? "tucked" : statusOf(fraction, window.id === topId),
      coveredFraction: fraction,
    };
  });
  return { mode: "canvas", rows, warnedCount: rows.filter((row) => row.coveredFraction >= COVERED_WARNING_FRACTION).length };
}

export function describeDockWindows(layout: EditableLayout, whole: DockPlacement): OpenWindowsView {
  const dock = visibleDock(whole, layout.placement.tucked);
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
      status: isTucked(layout.placement, window.id) ? "tucked" : hidden ? "tab-hidden" : "tab-shown",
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

export function openWindowsLabel(view: OpenWindowsView): string {
  return view.warnedCount > 0 ? `열린 창 ${view.rows.length}, 가려진 창 ${view.warnedCount}` : `열린 창 ${view.rows.length}`;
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
