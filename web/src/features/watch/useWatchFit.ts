import { type RefObject, useLayoutEffect, useMemo, useState } from "react";
import type { WatchExtraColumn } from "../../lib/watchlist";
import type { DensitySpec } from "../../persist/density";
import { fitWatchRow, type WatchFit } from "./columns";

export interface MeasuredWatchFit extends WatchFit {
  readonly hidden: readonly WatchExtraColumn[];
  readonly scrollbarPx: number;
  readonly width: number;
}

interface ScrollerSize {
  readonly width: number;
  readonly scrollbarPx: number;
}

export function useWatchFit(scroller: RefObject<HTMLElement | null>, chosen: readonly WatchExtraColumn[], { rowFontPx, winPadXPx }: DensitySpec): MeasuredWatchFit {
  const [size, setSize] = useState<ScrollerSize>({ width: 0, scrollbarPx: 0 });
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const read = () => {
      const width = element.clientWidth;
      const scrollbarPx = Math.max(0, element.offsetWidth - width);
      setSize((now) => (now.width === width && now.scrollbarPx === scrollbarPx ? now : { width, scrollbarPx }));
    };
    const observer = new ResizeObserver(read);
    observer.observe(element);
    read();
    return () => observer.disconnect();
  }, [scroller]);

  const { width, scrollbarPx } = size;
  return useMemo(() => {
    const fit = width > 0 ? fitWatchRow(chosen, width, rowFontPx, winPadXPx) : { shown: chosen, line: "column" as const };
    return { ...fit, hidden: chosen.filter((column) => !fit.shown.includes(column)), scrollbarPx, width };
  }, [chosen, width, scrollbarPx, rowFontPx, winPadXPx]);
}
