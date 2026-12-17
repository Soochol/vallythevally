import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WatchSection } from "../../lib/watchlist";
import { listRowHeightPx, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { useInView } from "../market-page/useInView";
import { useWatchWindowLease } from "./watchLease";
import { findWatchRowTop, planWatchVirtual, sameSymbols, WATCH_FIRST_PAINT_HEIGHT, WATCH_GROUP_GAP, type WatchSectionSlice, type WatchViewport } from "./watchVirtual";

const CELL_IN_VIEW = { rootMargin: "0px", initial: true } as const;

export interface WatchCellHandle {
  revealRow(key: string): boolean;
}

interface WatchCellProps {
  readonly index: number;
  readonly framed: boolean;
  readonly cols: number;
  readonly listName: string;
  readonly sections: readonly WatchSection[];
  readonly grouped: boolean;
  readonly collapsed: readonly string[];
  readonly onScreen: boolean;
  readonly needsMicro: boolean;
  readonly probe: RefObject<HTMLDivElement | null> | null;
  readonly head: ReactNode;
  readonly foot: ReactNode;
  readonly register: (index: number, handle: WatchCellHandle | null) => void;
  readonly renderSection: (section: WatchSection, slice: WatchSectionSlice) => ReactNode;
  readonly cellProps: Pick<React.HTMLAttributes<HTMLElement>, "onDragOverCapture" | "onDropCapture" | "onDragLeave">;
  readonly onScrollerDragLeave: (e: React.DragEvent<HTMLElement>) => void;
  readonly dropOver: boolean;
}

export function WatchCell({ index, framed, cols, listName, sections, grouped, collapsed, onScreen, needsMicro, probe, head, foot, register, renderSection, cellProps, onScrollerDragLeave, dropOver }: WatchCellProps) {
  const root = useRef<HTMLDivElement>(null);
  const ownScroller = useRef<HTMLDivElement>(null);
  const scroller = probe ?? ownScroller;
  const inView = useInView(root, CELL_IN_VIEW);
  const listRowHeight = listRowHeightPx(useDensity());

  const [viewport, setViewport] = useState<WatchViewport>(() => ({
    top: 0,
    height: WATCH_FIRST_PAINT_HEIGHT,
    rowHeight: listRowHeight + PAIR_ROW_EXTRA_PX,
    headHeight: listRowHeight,
    groupGap: WATCH_GROUP_GAP,
  }));

  const measureViewport = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const headHeight = parseFloat(getComputedStyle(element).getPropertyValue("--row-h")) || listRowHeight;
    const rowHeight = headHeight + PAIR_ROW_EXTRA_PX;
    const top = Math.floor(Math.max(0, element.scrollTop) / rowHeight) * rowHeight;
    const height = element.clientHeight > 0 ? element.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setViewport((prev) =>
      prev.top === top && prev.height === height && prev.rowHeight === rowHeight && prev.headHeight === headHeight
        ? prev
        : { top, height, rowHeight, headHeight, groupGap: WATCH_GROUP_GAP },
    );
  }, [listRowHeight, scroller]);

  useLayoutEffect(() => {
    measureViewport();
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureViewport);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measureViewport, scroller]);

  const plan = useMemo(() => planWatchVirtual(sections, grouped, collapsed, viewport), [sections, grouped, collapsed, viewport]);
  const stableLeased = useRef(plan.leasedSymbols);
  if (!sameSymbols(stableLeased.current, plan.leasedSymbols)) stableLeased.current = plan.leasedSymbols;
  useWatchWindowLease(onScreen && inView, stableLeased.current, needsMicro);

  useEffect(() => {
    register(index, {
      revealRow: (key) => {
        const box = scroller.current;
        const top = findWatchRowTop(sections, grouped, collapsed, key, viewport);
        if (!box || top === null) return false;
        const bottom = top + viewport.rowHeight;
        if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, bottom - box.clientHeight);
        else if (top < box.scrollTop) box.scrollTop = top;
        measureViewport();
        return true;
      },
    });
    return () => register(index, null);
  }, [register, index, scroller, sections, grouped, collapsed, viewport, measureViewport]);

  return (
    <div
      ref={root}
      role={framed ? "group" : undefined}
      aria-label={framed ? `칸 ${index + 1}` : undefined}
      data-watch-cell={index}
      data-framed={framed ? "" : undefined}
      data-first-col={index % cols === 0 ? "" : undefined}
      data-first-row={index < cols ? "" : undefined}
      data-group-drop={dropOver ? "" : undefined}
      className="watch-cell"
      {...cellProps}
    >
      {head}
      <div
        ref={scroller}
        data-watch-scroller=""
        tabIndex={-1}
        role={grouped && !framed ? "group" : undefined}
        aria-label={grouped && !framed ? listName : undefined}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none [scrollbar-gutter:stable]"
        onScroll={measureViewport}
        onDragLeave={onScrollerDragLeave}
      >
        <div className="flex min-h-full flex-col">
          {sections.map((section, at) => renderSection(section, plan.slices[at]!))}
          {foot}
        </div>
      </div>
    </div>
  );
}
