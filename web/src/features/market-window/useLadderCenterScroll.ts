import { type RefObject, useCallback, useLayoutEffect } from "react";
import type { LadderRow } from "./ladder";

export interface LadderCenterScrollOptions {
  readonly headSelector?: string;
  readonly hasHead?: boolean;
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
  const { headSelector, hasHead = false, rowHeightPx } = options;
  const currentIndex = rows.findIndex((row) => row.current);
  const firstBidIndex = rows.findIndex((row) => row.bid !== null);
  const hasPricedRows = rows.some((row) => row.price !== null);
  const hasCurrent = currentIndex >= 0;

  const center = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    if (!hasPricedRows || maxScrollTop <= 1) {
      if (element.scrollTop !== 0) element.scrollTop = 0;
      return;
    }
    const raw = centerRowOffset(element, !hasCurrent, headSelector);
    if (raw === null) return;
    const target = Math.min(maxScrollTop, raw);
    if (Math.abs(element.scrollTop - target) >= 1) element.scrollTop = target;
  }, [containerRef, hasCurrent, hasPricedRows, headSelector]);

  useLayoutEffect(() => {
    center();
  }, [currentIndex, firstBidIndex, hasHead, hasPricedRows, rowHeightPx, center]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      center();
    });
    observer.observe(element);
    const content = element.querySelector<HTMLElement>(".mw-ladder") ?? element.firstElementChild;
    if (content) observer.observe(content);
    const head = headSelector ? element.querySelector<HTMLElement>(headSelector) : null;
    if (head && head !== content) observer.observe(head);
    const onScroll = () => {
      center();
    };
    element.addEventListener("scroll", onScroll);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", onScroll);
    };
  }, [containerRef, hasHead, hasPricedRows, headSelector, center]);
}
