import { type RefObject, useCallback, useLayoutEffect, useState } from "react";
import type { LadderRow } from "../market-window/ladder";
import { computeEmptyRowDock, type DockPlacement, LADDER_TOP_PAD_PX, sameDockPlacement } from "./emptyRowDock";

interface UseEmptyRowDockInput {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly rows: readonly LadderRow[];
  readonly rowHeightPx: number;
  readonly headSelector?: string;
  readonly enabled: boolean;
}

function resolveRenderedRowHeightPx(element: HTMLElement, fallback: number): number {
  const sampleRow = element.querySelector<HTMLElement>(".mw-lr");
  if (sampleRow !== null) {
    const rectH = sampleRow.getBoundingClientRect().height;
    if (rectH > 0 && Number.isFinite(rectH)) return rectH;
    if (sampleRow.offsetHeight > 0) return sampleRow.offsetHeight;
    const computedH = Number.parseFloat(getComputedStyle(sampleRow).height);
    if (computedH > 0 && Number.isFinite(computedH)) return computedH;
  }
  const cssVar = Number.parseFloat(getComputedStyle(element).getPropertyValue("--mw-row-h"));
  if (cssVar > 0 && Number.isFinite(cssVar)) return cssVar;
  return fallback;
}

function resolveLadderTopPadPx(ladderEl: HTMLElement | null): number {
  if (ladderEl === null) return LADDER_TOP_PAD_PX;
  const padTop = Number.parseFloat(getComputedStyle(ladderEl).paddingTop);
  return Number.isFinite(padTop) && padTop >= 0 ? padTop : LADDER_TOP_PAD_PX;
}

export function useEmptyRowDock({
  containerRef,
  rows,
  rowHeightPx,
  headSelector,
  enabled,
}: UseEmptyRowDockInput): DockPlacement | null {
  const [dock, setDock] = useState<DockPlacement | null>(null);

  const measure = useCallback(() => {
    const element = containerRef.current;
    if (!enabled || element === null) {
      setDock((prev) => (prev === null ? prev : null));
      return;
    }
    const headHeightPx = headSelector ? (element.querySelector<HTMLElement>(headSelector)?.offsetHeight ?? 0) : 0;
    const ladderEl = element.querySelector<HTMLElement>(".mw-ladder");
    const stageWidth = ladderEl?.clientWidth || element.clientWidth;
    const effectiveRowHeightPx = resolveRenderedRowHeightPx(element, rowHeightPx);
    const topPadPx = resolveLadderTopPadPx(ladderEl);
    const next = computeEmptyRowDock({
      rows,
      rowHeightPx: effectiveRowHeightPx,
      scrollTop: element.scrollTop,
      viewportHeight: element.clientHeight,
      headHeightPx,
      containerWidth: stageWidth,
      topPadPx,
    });
    setDock((prev) => (sameDockPlacement(prev, next) ? prev : next));
  }, [containerRef, rows, rowHeightPx, headSelector, enabled]);

  useLayoutEffect(() => {
    if (!enabled) {
      setDock((prev) => (prev === null ? prev : null));
      return;
    }
    measure();
    const element = containerRef.current;
    if (element === null) return;

    const onScroll = () => measure();
    element.addEventListener("scroll", onScroll, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(element);
      const ladderEl = element.querySelector<HTMLElement>(".mw-ladder");
      if (ladderEl !== null) observer.observe(ladderEl);
    }

    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [enabled, measure, containerRef]);

  return enabled ? dock : null;
}
