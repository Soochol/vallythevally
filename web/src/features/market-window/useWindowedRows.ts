import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { type Density, tapeRowHeightPx } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { type RowRange, visibleRowRange } from "../order/priceRange";

export const ROW_HEIGHT_PX = 24;
const OVERSCAN_ROWS = 12;
const FIRST_PAINT_HEIGHT_PX = 600;
const FIRST_PAINT_WIDTH_PX = 600;

interface Viewport {
  readonly top: number;
  readonly height: number;
  readonly width: number;
}

export interface WindowedRows {
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly list: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
  readonly range: RowRange;
  readonly spacing: { readonly paddingTop: number; readonly paddingBottom: number };
  readonly width: number;
  readonly rowHeight: number;
}

export function useWindowedRows(rowCount: number, rowHeightPx?: number | ((density: Density) => number)): WindowedRows {
  const density = useDensity();
  const rowHeight = typeof rowHeightPx === "function" ? rowHeightPx(density) : (rowHeightPx ?? tapeRowHeightPx(density));
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: FIRST_PAINT_HEIGHT_PX, width: FIRST_PAINT_WIDTH_PX });

  const measure = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const listTop = list.current ? list.current.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop : 0;
    const top = Math.floor(Math.max(0, element.scrollTop - listTop) / rowHeight) * rowHeight;
    const height = element.clientHeight;
    const width = element.clientWidth > 0 ? element.clientWidth : FIRST_PAINT_WIDTH_PX;
    setViewport((previous) => (previous.top === top && previous.height === height && previous.width === width ? previous : { top, height, width }));
  }, [rowHeight]);

  useLayoutEffect(() => {
    measure();
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  const range = visibleRowRange(viewport.top, viewport.height, rowCount, rowHeight, OVERSCAN_ROWS);
  return {
    scroller,
    list,
    onScroll: measure,
    range,
    spacing: { paddingTop: range.start * rowHeight, paddingBottom: (rowCount - range.end) * rowHeight },
    width: viewport.width,
    rowHeight,
  };
}
