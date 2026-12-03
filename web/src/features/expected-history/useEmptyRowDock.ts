import { type RefObject, useCallback, useLayoutEffect, useState } from "react";
import type { LadderRow } from "../market-window/ladder";
import { computeEmptyRowDock, type DockPlacement, sameDockPlacement } from "./emptyRowDock";

interface UseEmptyRowDockInput {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly rows: readonly LadderRow[];
  readonly rowHeightPx: number;
  readonly headSelector?: string;
  readonly enabled: boolean;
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
    const stageWidth = element.querySelector<HTMLElement>(".mw-ladder")?.clientWidth ?? element.clientWidth;
    const next = computeEmptyRowDock({
      rows,
      rowHeightPx,
      scrollTop: element.scrollTop,
      viewportHeight: element.clientHeight,
      headHeightPx,
      containerWidth: stageWidth,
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
    }

    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [enabled, measure, containerRef]);

  return enabled ? dock : null;
}
