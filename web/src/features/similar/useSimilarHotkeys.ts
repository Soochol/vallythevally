import { useEffect } from "react";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useLayoutStore, type SimilarWindowState } from "../../stores/layout";
import { periodTargetCellId, useSelectionStore } from "../../stores/selection";
import { isChartLinkedToSimilar, useSimilarStore } from "../../stores/similar";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { findSimilarWindowForCell } from "./linkedSimilar";
import { installSimilarLayoutWatcher, navigateStepCase, navigateToRef, resumeFromFree } from "./navigate";

function focusedSimilarWindowId(target: EventTarget | null): WindowId | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>('[data-testid="similar-window"][data-window-id]');
  return (el?.dataset.windowId as WindowId | undefined) ?? null;
}

function hasOpenPopover(): boolean {
  return typeof document !== "undefined" && document.querySelector("[popover]:popover-open") !== null;
}

function resolveActiveSimilarWindow(target: EventTarget | null): {
  readonly winId: WindowId;
  readonly inSimilar: boolean;
  readonly targetCell: WindowId;
} | null {
  const layout = useLayoutStore.getState().layout;
  const similarById = new Map(
    layout.windows
      .filter((w): w is SimilarWindowState => w.kind === "similar")
      .map((w) => [w.id, w]),
  );
  if (similarById.size === 0) return null;

  const sel = useSelectionStore.getState();
  const targetCell = periodTargetCellId(layout, sel);

  const focused = focusedSimilarWindowId(target);
  if (focused && similarById.has(focused)) {
    return { winId: focused, inSimilar: true, targetCell };
  }

  const targetChart = layout.windows.find((w) => w.id === targetCell && w.kind === "chart");
  if (!targetChart || targetChart.kind !== "chart") return null;

  const entries = useSimilarStore.getState().windows;
  for (const [id, entry] of Object.entries(entries) as [WindowId, (typeof entries)[WindowId]][]) {
    const simWin = similarById.get(id);
    if (!simWin || !entry.session || !isChartLinkedToSimilar(targetChart, simWin)) continue;
    if (entry.nav.kind === "case" && entry.nav.cellId === targetCell) {
      return { winId: id, inSimilar: false, targetCell };
    }
  }
  for (const [id, entry] of Object.entries(entries) as [WindowId, (typeof entries)[WindowId]][]) {
    const simWin = similarById.get(id);
    if (!simWin || !entry.session || !isChartLinkedToSimilar(targetChart, simWin)) continue;
    if (entry.nav.kind === "free" && entry.nav.cellId === targetCell && entry.nav.resume !== null && !entry.nav.dismissed) {
      return { winId: id, inSimilar: false, targetCell };
    }
  }

  const linked = findSimilarWindowForCell(layout, targetCell);
  if (linked) return { winId: linked.id, inSimilar: false, targetCell };
  return null;
}

export function useSimilarHotkeys(enabled: boolean): void {
  const hasSimilar = useLayoutStore((s) => s.layout.windows.some((w) => w.kind === "similar"));

  useEffect(() => {
    if (!hasSimilar) return;
    const stopWatcher = installSimilarLayoutWatcher();
    if (!enabled) return () => { stopWatcher(); };

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (useSelectionStore.getState().dialog !== null || hasOpenPopover()) return;
      if (isTypingTarget(e.target)) return;
      const step = e.shiftKey ? 0 : e.code === "KeyK" ? -1 : e.code === "KeyJ" ? 1 : 0;
      if (step === 0) return;

      const resolved = resolveActiveSimilarWindow(e.target);
      if (!resolved) return;
      const { winId, inSimilar, targetCell } = resolved;
      const entry = useSimilarStore.getState().windows[winId];
      if (!entry?.session) return;
      if (!inSimilar && !(entry.nav.kind === "case" && entry.nav.cellId === targetCell)) return;

      e.preventDefault();
      e.stopPropagation();
      navigateStepCase(winId, step, inSimilar ? undefined : targetCell);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (useSelectionStore.getState().dialog !== null || hasOpenPopover()) return;
      if (isTypingTarget(e.target)) return;

      const resolved = resolveActiveSimilarWindow(e.target);
      if (!resolved) return;

      const { winId, inSimilar, targetCell } = resolved;
      const entry = useSimilarStore.getState().windows[winId];
      if (!entry?.session) return;

      if (e.key === "Escape") {
        const drawing = useDrawingSession.getState();
        const cellDraw = cellDrawing(drawing, targetCell);
        if (
          drawing.tool !== null ||
          drawing.mode !== null ||
          cellDraw.editor !== null ||
          cellDraw.selected.length > 0
        ) {
          return;
        }
        if (entry.nav.kind === "free" && entry.nav.resume !== null && !entry.nav.dismissed) {
          if (!inSimilar && entry.nav.cellId !== targetCell) return;
          e.preventDefault();
          resumeFromFree(winId);
          return;
        }
        if (entry.nav.kind === "case") {
          if (!inSimilar && entry.nav.cellId !== targetCell) return;
          e.preventDefault();
          navigateToRef(winId);
          return;
        }
        return;
      }

      if (e.key === "b" || e.key === "B") {
        if (!inSimilar && !(entry.nav.kind === "case" && entry.nav.cellId === targetCell)) return;
        const key = entry.nav.kind === "case" ? entry.nav.key : entry.session.cursorKey;
        if (key) {
          e.preventDefault();
          useSimilarStore.getState().toggleBookmark(winId, key);
        }
      }
    };

    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      stopWatcher();
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [hasSimilar, enabled]);
}
