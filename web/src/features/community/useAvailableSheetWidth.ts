import { type RefObject, useLayoutEffect, useState } from "react";
import { RAIL_RESERVE_PX } from "./sheetLayout";

const MIN_AVAILABLE_SHEET_WIDTH = 320;
const CONTAINER_EDGE_GAP_PX = 8;

export interface UseAvailableSheetWidthOptions {
  readonly containerRef?: RefObject<HTMLElement | null>;
  readonly enabled?: boolean;
}

function measureAvailableSheetWidth(containerRef?: RefObject<HTMLElement | null>): number {
  const measured = containerRef?.current?.clientWidth;
  if (measured && measured > 0) return measured - CONTAINER_EDGE_GAP_PX;
  const viewport = typeof window === "undefined" ? 1440 : window.innerWidth;
  return viewport - RAIL_RESERVE_PX;
}

export function useAvailableSheetWidth({
  containerRef,
  enabled = true,
}: UseAvailableSheetWidthOptions = {}): number {
  const [availableWidth, setAvailableWidth] = useState<number>(() => measureAvailableSheetWidth(containerRef));

  useLayoutEffect(() => {
    if (!enabled) return;
    setAvailableWidth(measureAvailableSheetWidth(containerRef));
    const target = containerRef?.current ?? null;
    if (target !== null && typeof ResizeObserver !== "undefined") {
      const update = () => {
        const width = target.clientWidth;
        if (width > 0) setAvailableWidth(width - CONTAINER_EDGE_GAP_PX);
      };
      const observer = new ResizeObserver(update);
      observer.observe(target);
      return () => observer.disconnect();
    }
    const onResize = () => setAvailableWidth(measureAvailableSheetWidth(containerRef));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [containerRef, enabled]);

  return Math.max(MIN_AVAILABLE_SHEET_WIDTH, availableWidth);
}
