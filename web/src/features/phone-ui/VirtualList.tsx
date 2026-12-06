import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PHONE_VIRTUAL_OVERSCAN } from "./types";

export interface VirtualWindowInput {
  readonly totalCount: number;
  readonly rowHeight: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscan?: number;
}

export interface VirtualWindow {
  readonly start: number;
  readonly end: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly offsetY: number;
  readonly totalHeight: number;
}

export function computeVirtualWindow({
  totalCount,
  rowHeight,
  scrollTop,
  viewportHeight,
  overscan = PHONE_VIRTUAL_OVERSCAN,
}: VirtualWindowInput): VirtualWindow {
  const count = Math.max(0, Math.floor(totalCount));
  const safeRowHeight = Math.max(1, rowHeight);
  const safeViewportHeight = Math.max(safeRowHeight, viewportHeight);
  const safeScrollTop = Math.max(0, scrollTop);
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const totalHeight = count * safeRowHeight;

  if (count === 0) {
    return { start: 0, end: 0, visibleStart: 0, visibleEnd: 0, offsetY: 0, totalHeight: 0 };
  }

  const maxScrollTop = Math.max(0, totalHeight - safeViewportHeight);
  const clampedScrollTop = Math.min(safeScrollTop, maxScrollTop);

  const visibleStart = Math.max(0, Math.min(count, Math.floor(clampedScrollTop / safeRowHeight)));
  const visibleEnd = Math.max(
    visibleStart,
    Math.min(count, Math.ceil((clampedScrollTop + safeViewportHeight) / safeRowHeight)),
  );
  const start = Math.max(0, visibleStart - safeOverscan);
  const end = Math.min(count, visibleEnd + safeOverscan);

  return {
    start,
    end,
    visibleStart,
    visibleEnd,
    offsetY: start * safeRowHeight,
    totalHeight,
  };
}

export interface VirtualListProps<T> {
  readonly items: readonly T[];
  readonly rowHeight: number;
  readonly getKey: (item: T, index: number) => string;
  readonly renderRow: (item: T, index: number) => ReactNode;
  readonly overscan?: number;
  readonly viewportHeight?: number;
  readonly onVisibleRangeChange?: (visibleStart: number, visibleEnd: number) => void;
  readonly scrollRef?: RefObject<HTMLDivElement | null>;
  readonly ariaLabel?: string;
  readonly role?: string;
  readonly empty?: ReactNode;
  readonly className?: string;
}

const DEFAULT_VIEWPORT_HEIGHT = 600;

export function VirtualList<T>({
  items,
  rowHeight,
  getKey,
  renderRow,
  overscan = PHONE_VIRTUAL_OVERSCAN,
  viewportHeight,
  onVisibleRangeChange,
  scrollRef,
  ariaLabel,
  role,
  empty,
  className = "",
}: VirtualListProps<T>) {
  const internalRef = useRef<HTMLDivElement>(null);
  const hostRef = scrollRef ?? internalRef;
  const [scrollTop, setScrollTop] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState<number>(DEFAULT_VIEWPORT_HEIGHT);
  const hasListHost = items.length > 0 || empty === undefined;

  useEffect(() => {
    if (viewportHeight !== undefined || !hasListHost) return;
    const host = hostRef.current;
    if (!host) return;
    const sync = () => {
      const next = Math.round(host.clientHeight);
      if (next > 0) setMeasuredHeight(next);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => observer.disconnect();
  }, [hostRef, viewportHeight, hasListHost]);

  const effectiveHeight = viewportHeight ?? measuredHeight;
  const maxScrollTop = Math.max(0, items.length * Math.max(1, rowHeight) - Math.max(Math.max(1, rowHeight), effectiveHeight));
  const clampedScrollTop = Math.min(scrollTop, maxScrollTop);

  useLayoutEffect(() => {
    if (scrollTop <= maxScrollTop) return;
    setScrollTop(maxScrollTop);
    const host = hostRef.current;
    if (host && host.scrollTop > maxScrollTop) {
      host.scrollTop = maxScrollTop;
    }
  }, [scrollTop, maxScrollTop, hostRef]);

  const windowState = useMemo(
    () =>
      computeVirtualWindow({
        totalCount: items.length,
        rowHeight,
        scrollTop: clampedScrollTop,
        viewportHeight: effectiveHeight,
        overscan,
      }),
    [items.length, rowHeight, clampedScrollTop, effectiveHeight, overscan],
  );

  useEffect(() => {
    onVisibleRangeChange?.(windowState.visibleStart, windowState.visibleEnd);
  }, [onVisibleRangeChange, windowState.visibleStart, windowState.visibleEnd]);

  if (items.length === 0 && empty !== undefined) {
    return <>{empty}</>;
  }

  const rendered: ReactNode[] = [];
  for (let index = windowState.start; index < windowState.end; index++) {
    const item = items[index]!;
    rendered.push(
      <div
        key={getKey(item, index)}
        data-virtual-index={index}
        style={{ height: rowHeight }}
        className="phone-vlist-row"
      >
        {renderRow(item, index)}
      </div>,
    );
  }

  return (
    <div
      ref={hostRef}
      role={role}
      aria-label={ariaLabel}
      data-rendered-rows={rendered.length}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      className={className ? `phone-vlist ${className}` : "phone-vlist"}
    >
      <div className="phone-vlist-spacer" style={{ height: windowState.totalHeight }}>
        <div
          className="phone-vlist-window"
          style={{ transform: `translateY(${windowState.offsetY}px)` }}
        >
          {rendered}
        </div>
      </div>
    </div>
  );
}
