import { useEffect } from "react";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { useDrawingSession } from "../../stores/drawingSession";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { findSimilarWindowForCell } from "./linkedSimilar";
import { installSimilarLayoutWatcher, navigateStepCase, navigateToRef, resumeFromFree } from "./navigate";

function focusedSimilarWindowId(target: EventTarget | null): WindowId | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>('[data-testid="similar-window"][data-window-id]');
  return (el?.dataset.windowId as WindowId | undefined) ?? null;
}

function resolveActiveSimilarWindow(target: EventTarget | null): {
  readonly winId: WindowId;
  readonly inSimilar: boolean;
} | null {
  const layout = useLayoutStore.getState().layout;
  const layoutIds = new Set(layout.windows.filter((w) => w.kind === "similar").map((w) => w.id));
  if (layoutIds.size === 0) return null;

  const focused = focusedSimilarWindowId(target);
  if (focused && layoutIds.has(focused)) {
    return { winId: focused, inSimilar: true };
  }

  const activeCell = useSelectionStore.getState().activeCell;
  const entries = useSimilarStore.getState().windows;
  for (const [id, entry] of Object.entries(entries) as [WindowId, (typeof entries)[WindowId]][]) {
    if (!layoutIds.has(id) || !entry.session) continue;
    if (entry.nav.kind === "case" && entry.nav.cellId === activeCell) {
      return { winId: id, inSimilar: false };
    }
  }
  for (const [id, entry] of Object.entries(entries) as [WindowId, (typeof entries)[WindowId]][]) {
    if (!layoutIds.has(id) || !entry.session) continue;
    if (entry.nav.kind === "free" && entry.nav.cellId === activeCell && entry.nav.resume !== null && !entry.nav.dismissed) {
      return { winId: id, inSimilar: false };
    }
  }

  const linked = findSimilarWindowForCell(layout, activeCell);
  if (linked) return { winId: linked.id, inSimilar: false };
  return null;
}

export function useSimilarHotkeys(): void {
  const hasSimilar = useLayoutStore((s) => s.layout.windows.some((w) => w.kind === "similar"));

  useEffect(() => {
    if (!hasSimilar) return;
    const stopWatcher = installSimilarLayoutWatcher();

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (useSelectionStore.getState().dialog !== null) return;
      if (isTypingTarget(e.target)) return;
      if (e.key !== "[" && e.key !== "]") return;

      const resolved = resolveActiveSimilarWindow(e.target);
      if (!resolved) return;
      const { winId, inSimilar } = resolved;
      const entry = useSimilarStore.getState().windows[winId];
      if (!entry?.session) return;
      if (!inSimilar && entry.nav.kind !== "case") return;

      e.preventDefault();
      e.stopPropagation();
      navigateStepCase(winId, e.key === "[" ? -1 : 1);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (useSelectionStore.getState().dialog !== null) return;
      if (isTypingTarget(e.target)) return;

      const resolved = resolveActiveSimilarWindow(e.target);
      if (!resolved) return;

      const { winId, inSimilar } = resolved;
      const entry = useSimilarStore.getState().windows[winId];
      if (!entry?.session) return;

      if (e.key === "Escape") {
        const drawing = useDrawingSession.getState();
        if (drawing.tool !== null || drawing.mode !== null) return;
        if (entry.nav.kind === "free" && entry.nav.resume !== null && !entry.nav.dismissed) {
          e.preventDefault();
          resumeFromFree(winId);
          return;
        }
        if (entry.nav.kind === "case") {
          e.preventDefault();
          navigateToRef(winId);
          return;
        }
        return;
      }

      if (e.key === "b" || e.key === "B") {
        if (!inSimilar && entry.nav.kind !== "case") return;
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
  }, [hasSimilar]);
}
