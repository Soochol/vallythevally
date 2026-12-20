import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import type { LadderRow } from "./ladder";

export interface LadderCenterScrollOptions {
  readonly headSelector?: string;
  readonly rowHeightPx?: number;
}

export function centerRowOffset(element: HTMLElement, fallbackToBid: boolean, headSelector?: string): number | null {
  const row = element.querySelector<HTMLElement>(".mw-lr[data-current]") ?? (fallbackToBid ? element.querySelector<HTMLElement>('.mw-lr[data-side="bid"]') : null);
  if (row === null) return null;
  const head = headSelector === undefined ? 0 : (element.querySelector<HTMLElement>(headSelector)?.offsetHeight ?? 0);
  const rowCenter = row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop + row.offsetHeight / 2;
  return Math.max(0, rowCenter - head - (element.clientHeight - head) / 2);
}

export function useLadderCenterScroll(
  containerRef: RefObject<HTMLElement | null>,
  rows: readonly LadderRow[],
  options: LadderCenterScrollOptions = {},
): void {
  const { headSelector, rowHeightPx } = options;
  const currentIndex = rows.findIndex((row) => row.current);
  const firstBidIndex = rows.findIndex((row) => row.bid !== null);
  const hasPricedRows = rows.some((row) => row.price !== null);
  const hasCurrent = currentIndex >= 0;
  const latest = useRef({ hasCurrent, hasPricedRows, headSelector });
  latest.current = { hasCurrent, hasPricedRows, headSelector };

  const center = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const { hasCurrent: current, hasPricedRows: priced, headSelector: head } = latest.current;
    if (!priced || element.scrollHeight <= element.clientHeight + 1) {
      if (element.scrollTop !== 0) element.scrollTop = 0;
      return;
    }
    const top = centerRowOffset(element, !current, head);
    if (top !== null) element.scrollTop = top;
  }, [containerRef]);

  useLayoutEffect(() => {
    center();
  }, [currentIndex, firstBidIndex, hasPricedRows, rowHeightPx, center]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      center();
    });
    observer.observe(element);
    const content = element.querySelector<HTMLElement>(".mw-ladder") ?? element.firstElementChild;
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [containerRef, hasPricedRows, center]);
}
