import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { LadderRow } from "../market-window/ladder";
import {
  computeEmptyRowDock,
  type DockHorizontalSpan,
  type DockPlacement,
  LADDER_TOP_PAD_PX,
  sameDockPlacement,
} from "./emptyRowDock";

interface UseEmptyRowDockInput {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly rows: readonly LadderRow[];
  readonly rowHeightPx: number;
  readonly headSelector?: string;
  readonly enabled: boolean;
}

interface LayoutMetrics {
  readonly headHeightPx: number;
  readonly stageWidth: number;
  readonly effectiveRowHeightPx: number;
  readonly topPadPx: number;
  readonly pinnedTopPx: number;
  readonly pinnedBottomPx: number;
  readonly viewportHeight: number;
  readonly topSpan: DockHorizontalSpan;
  readonly bottomSpan: DockHorizontalSpan;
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

function readHorizontalSpans(
  ladderEl: HTMLElement | null,
  stageWidth: number,
): { readonly topSpan: DockHorizontalSpan; readonly bottomSpan: DockHorizontalSpan } {
  const full: DockHorizontalSpan = { leftPx: 0, widthPx: stageWidth };
  if (ladderEl === null) return { topSpan: full, bottomSpan: full };
  const ladderRect = ladderEl.getBoundingClientRect();
  if (!(ladderRect.width > 0)) return { topSpan: full, bottomSpan: full };

  let topSpan: DockHorizontalSpan = full;
  const infoCell = ladderEl.querySelector<HTMLElement>(".mw-info-cell");
  if (infoCell !== null) {
    const infoRect = infoCell.getBoundingClientRect();
    if (infoRect.width > 0 && infoRect.height > 0) {
      topSpan = { leftPx: 0, widthPx: Math.max(0, Math.floor(infoRect.left - ladderRect.left)) };
    }
  }

  let bottomSpan: DockHorizontalSpan = full;
  const tradeBox = ladderEl.querySelector<HTMLElement>(".mw-box");
  if (tradeBox !== null) {
    const boxRect = tradeBox.getBoundingClientRect();
    if (boxRect.width > 0 && boxRect.height > 0) {
      const leftPx = Math.max(0, Math.ceil(boxRect.right - ladderRect.left));
      bottomSpan = { leftPx, widthPx: Math.max(0, Math.floor(stageWidth - leftPx)) };
    }
  }

  return { topSpan, bottomSpan };
}

function readLayoutMetrics(element: HTMLElement, headSelector: string | undefined, rowHeightPx: number): LayoutMetrics {
  const headHeightPx = headSelector ? (element.querySelector<HTMLElement>(headSelector)?.offsetHeight ?? 0) : 0;
  const ladderEl = element.querySelector<HTMLElement>(".mw-ladder");
  const stageWidth = ladderEl?.clientWidth || element.clientWidth;
  const effectiveRowHeightPx = resolveRenderedRowHeightPx(element, rowHeightPx);
  const pinnedTopPx = ladderEl?.querySelector<HTMLElement>('.mw-limit[data-limit-row="upper"]')?.offsetHeight ?? 0;
  const pinnedBottomPx = ladderEl?.querySelector<HTMLElement>('.mw-limit[data-limit-row="lower"]')?.offsetHeight ?? 0;
  const topPadPx = resolveLadderTopPadPx(ladderEl) + pinnedTopPx;
  const { topSpan, bottomSpan } = readHorizontalSpans(ladderEl, stageWidth);
  return {
    headHeightPx,
    stageWidth,
    effectiveRowHeightPx,
    topPadPx,
    pinnedTopPx,
    pinnedBottomPx,
    viewportHeight: element.clientHeight,
    topSpan,
    bottomSpan,
  };
}

const LAYOUT_ATTR_FILTER = ["data-rate-hidden", "data-ladder-density", "data-divider", "data-summary-open"];

export function useEmptyRowDock({
  containerRef,
  rows,
  rowHeightPx,
  headSelector,
  enabled,
}: UseEmptyRowDockInput): DockPlacement | null {
  const [dock, setDock] = useState<DockPlacement | null>(null);
  const metricsRef = useRef<LayoutMetrics | null>(null);
  const rowsRef = useRef<readonly LadderRow[]>(rows);
  rowsRef.current = rows;

  const computeWithMetrics = useCallback((element: HTMLElement, metrics: LayoutMetrics) => {
    const next = computeEmptyRowDock({
      rows: rowsRef.current,
      rowHeightPx: metrics.effectiveRowHeightPx,
      scrollTop: element.scrollTop,
      viewportHeight: metrics.viewportHeight,
      headHeightPx: metrics.headHeightPx,
      containerWidth: metrics.stageWidth,
      topPadPx: metrics.topPadPx,
      pinnedTopPx: metrics.pinnedTopPx,
      pinnedBottomPx: metrics.pinnedBottomPx,
      topSpan: metrics.topSpan,
      bottomSpan: metrics.bottomSpan,
    });
    setDock((prev) => (sameDockPlacement(prev, next) ? prev : next));
  }, []);

  const measureLayout = useCallback(() => {
    const element = containerRef.current;
    if (!enabled || element === null) {
      metricsRef.current = null;
      setDock((prev) => (prev === null ? prev : null));
      return;
    }
    const metrics = readLayoutMetrics(element, headSelector, rowHeightPx);
    metricsRef.current = metrics;
    computeWithMetrics(element, metrics);
  }, [containerRef, enabled, headSelector, rowHeightPx, computeWithMetrics]);

  const measureScroll = useCallback(() => {
    const element = containerRef.current;
    if (!enabled || element === null) {
      setDock((prev) => (prev === null ? prev : null));
      return;
    }
    const metrics = metricsRef.current ?? readLayoutMetrics(element, headSelector, rowHeightPx);
    metricsRef.current = metrics;
    computeWithMetrics(element, metrics);
  }, [containerRef, enabled, headSelector, rowHeightPx, computeWithMetrics]);

  useLayoutEffect(() => {
    if (!enabled) {
      metricsRef.current = null;
      setDock((prev) => (prev === null ? prev : null));
      return;
    }
    measureLayout();
    const element = containerRef.current;
    if (element === null) return;

    element.addEventListener("scroll", measureScroll, { passive: true });

    const observed = new Set<Element>();
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(measureLayout);
    }

    let observedLadder: HTMLElement | null = null;
    let observedInfo: HTMLElement | null = null;
    let observedBox: HTMLElement | null = null;

    const syncResizeTargets = (): boolean => {
      const nextLadder = element.querySelector<HTMLElement>(".mw-ladder");
      const nextInfo = nextLadder?.querySelector<HTMLElement>(".mw-info-cell") ?? null;
      const nextBox = nextLadder?.querySelector<HTMLElement>(".mw-box") ?? null;
      const changed = nextLadder !== observedLadder || nextInfo !== observedInfo || nextBox !== observedBox;
      observedLadder = nextLadder;
      observedInfo = nextInfo;
      observedBox = nextBox;
      if (resizeObserver !== null) {
        const wanted = new Set<Element>([element]);
        if (nextLadder !== null) wanted.add(nextLadder);
        if (nextInfo !== null) wanted.add(nextInfo);
        if (nextBox !== null) wanted.add(nextBox);
        for (const prev of observed) {
          if (!wanted.has(prev)) {
            resizeObserver.unobserve(prev);
            observed.delete(prev);
          }
        }
        for (const target of wanted) {
          if (!observed.has(target)) {
            resizeObserver.observe(target);
            observed.add(target);
          }
        }
      }
      return changed;
    };

    syncResizeTargets();

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver((records) => {
        const attrChanged = records.some((record) => record.type === "attributes");
        const structureChanged = syncResizeTargets();
        if (attrChanged || structureChanged) {
          measureLayout();
        }
      });
      mutationObserver.observe(element, { childList: true, subtree: true });
      const hostEl = element.closest<HTMLElement>(".bk, .od") ?? element.parentElement;
      if (hostEl !== null) {
        mutationObserver.observe(hostEl, { attributes: true, attributeFilter: LAYOUT_ATTR_FILTER });
      }
      mutationObserver.observe(element, { attributes: true, attributeFilter: LAYOUT_ATTR_FILTER });
    }

    return () => {
      element.removeEventListener("scroll", measureScroll);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [enabled, measureLayout, measureScroll, containerRef]);

  useLayoutEffect(() => {
    if (!enabled) return;
    measureScroll();
  }, [enabled, rows, measureScroll]);

  return enabled ? dock : null;
}
