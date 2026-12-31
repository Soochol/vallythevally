import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WatchSection } from "../../lib/watchlist";
import { listRowHeightPx, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { useInView } from "../market-page/useInView";
import { OverlayScrollbar } from "../ui/OverlayScrollbar";
import { useWatchWindowLease } from "./watchLease";
import { findWatchRowTop, type MemoHead, memoHeadsOf, planWatchVirtual, sameSymbols, WATCH_FIRST_PAINT_HEIGHT, watchMemoHeight, type WatchSectionSlice, type WatchViewport } from "./watchVirtual";

const OVERLAY_LEASE_MAX = 60;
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
  readonly editing: string | null;
  readonly onScreen: boolean;
  readonly needsMicro: boolean;
  readonly overlaid: boolean;
  readonly probe: RefObject<HTMLDivElement | null> | null;
  readonly cellHead?: ReactNode;
  readonly head: ReactNode;
  readonly foot: ReactNode;
  readonly body?: ReactNode;
  readonly register: (index: number, handle: WatchCellHandle | null) => void;
  readonly renderSection: (section: WatchSection, slice: WatchSectionSlice, head: MemoHead) => ReactNode;
  readonly cellProps: Pick<React.HTMLAttributes<HTMLElement>, "onDragEnterCapture" | "onDragOverCapture" | "onDropCapture" | "onDragLeave">;
  readonly onScrollerDragLeave: (e: React.DragEvent<HTMLElement>) => void;
  readonly dropOver: boolean;
}

export function WatchCell({ index, framed, cols, listName, sections, editing, onScreen, needsMicro, overlaid, probe, cellHead, head, foot, body, register, renderSection, cellProps, onScrollerDragLeave, dropOver }: WatchCellProps) {
  const root = useRef<HTMLDivElement>(null);
  const ownScroller = useRef<HTMLDivElement>(null);
  const scroller = probe ?? ownScroller;
  const inView = useInView(root, CELL_IN_VIEW);
  const listRowHeight = listRowHeightPx(useDensity());

  const [viewport, setViewport] = useState<WatchViewport>(() => ({
    top: 0,
    height: WATCH_FIRST_PAINT_HEIGHT,
    rowHeight: listRowHeight + PAIR_ROW_EXTRA_PX,
    memoHeight: watchMemoHeight(listRowHeight + PAIR_ROW_EXTRA_PX),
  }));

  const measureViewport = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const rowHeight = (parseFloat(getComputedStyle(element).getPropertyValue("--row-h")) || listRowHeight) + PAIR_ROW_EXTRA_PX;
    const top = Math.floor(Math.max(0, element.scrollTop) / rowHeight) * rowHeight;
    const height = element.clientHeight > 0 ? element.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setViewport((prev) =>
      prev.top === top && prev.height === height && prev.rowHeight === rowHeight
        ? prev
        : { top, height, rowHeight, memoHeight: watchMemoHeight(rowHeight) },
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

  const heads = useMemo(() => memoHeadsOf(sections, editing), [sections, editing]);
  const plan = useMemo(() => planWatchVirtual(sections, heads, viewport), [sections, heads, viewport]);
  const wanted = useMemo(() => (overlaid ? [...new Set(sections.flatMap((section) => section.symbols))].slice(0, OVERLAY_LEASE_MAX) : plan.leasedSymbols), [overlaid, sections, plan.leasedSymbols]);
  const stableLeased = useRef(wanted);
  if (!sameSymbols(stableLeased.current, wanted)) stableLeased.current = wanted;
  useWatchWindowLease(onScreen && inView, stableLeased.current, needsMicro);

  useEffect(() => {
    register(index, {
      revealRow: (key) => {
        const box = scroller.current;
        const top = findWatchRowTop(sections, heads, key, viewport);
        if (!box || top === null) return false;
        const bottom = top + viewport.rowHeight;
        if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, bottom - box.clientHeight);
        else if (top < box.scrollTop) box.scrollTop = top;
        measureViewport();
        return true;
      },
    });
    return () => register(index, null);
  }, [register, index, scroller, sections, heads, viewport, measureViewport]);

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
      {cellHead}
      {head}
      <div
        ref={scroller}
        data-watch-scroller=""
        tabIndex={-1}
        role={sections.length > 1 && !framed ? "group" : undefined}
        aria-label={sections.length > 1 && !framed ? listName : undefined}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-width:none]"
        onScroll={measureViewport}
        style={{ ["--watch-memo-h" as string]: `${viewport.memoHeight}px` }}
        onDragLeave={onScrollerDragLeave}
      >
        {body ?? (
          <div className="flex min-h-full flex-col">
            {sections.map((section, at) => renderSection(section, plan.slices[at]!, heads[at]!))}
            {foot}
          </div>
        )}
      </div>
      <OverlayScrollbar scroller={scroller} />
    </div>
  );
}
