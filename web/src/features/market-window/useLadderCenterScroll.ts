import { type MutableRefObject, type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import type { LadderRow } from "./ladder";

export interface LadderScrollMemory {
  top: number | null;
  restore: boolean;
}

export const emptyScrollMemory = (): LadderScrollMemory => ({ top: null, restore: false });

type ScrollPlace =
  | { readonly kind: "pending" }
  | { readonly kind: "placed"; readonly top: number }
  | { readonly kind: "user" };

export interface LadderCenterScrollOptions {
  readonly headSelector?: string;
  readonly scrollMemory?: MutableRefObject<LadderScrollMemory>;
  readonly replayLocked?: boolean;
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
): () => void {
  const { headSelector, scrollMemory, replayLocked = false } = options;
  const hasCurrent = rows.some((row) => row.current);
  const hasPricedRows = rows.some((row) => row.price !== null);
  const place = useRef<ScrollPlace>({ kind: "pending" });
  const restoredScroll = useRef(scrollMemory !== undefined && scrollMemory.current.restore ? scrollMemory.current.top : null);
  const latest = useRef({ hasCurrent, hasPricedRows, headSelector, scrollMemory });
  latest.current = { hasCurrent, hasPricedRows, headSelector, scrollMemory };

  const wasReplayLocked = useRef(replayLocked);
  useLayoutEffect(() => {
    const ended = wasReplayLocked.current && !replayLocked;
    wasReplayLocked.current = replayLocked;
    const element = containerRef.current;
    const memory = scrollMemory?.current;
    if (!ended || element === null || memory === undefined || memory.top === null) return;
    element.scrollTop = memory.top;
    place.current = { kind: "placed", top: element.scrollTop };
    memory.restore = false;
  }, [replayLocked, containerRef, scrollMemory]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    const remembered = restoredScroll.current;
    if (element === null || remembered === null || !hasPricedRows) return;
    restoredScroll.current = null;
    element.scrollTop = remembered;
    place.current = { kind: "placed", top: element.scrollTop };
    if (scrollMemory && !replayLocked) scrollMemory.current.restore = false;
  }, [containerRef, hasPricedRows, scrollMemory, replayLocked]);

  const tryCenter = useCallback(() => {
    const element = containerRef.current;
    const { hasCurrent: current, hasPricedRows: priced, headSelector: head, scrollMemory: memory } = latest.current;
    if (!element) return;
    if (!priced || element.scrollHeight <= element.clientHeight) {
      if (place.current.kind === "placed") place.current = { kind: "pending" };
      return;
    }
    if (place.current.kind !== "pending") return;
    const fallbackToBid = !current;
    const top = centerRowOffset(element, fallbackToBid, head);
    if (top === null) {
      if (fallbackToBid) place.current = { kind: "placed", top: element.scrollTop };
      return;
    }
    element.scrollTop = top;
    place.current = { kind: "placed", top: element.scrollTop };
    if (memory) memory.current.top = element.scrollTop;
  }, [containerRef]);

  useLayoutEffect(() => {
    tryCenter();
  }, [hasCurrent, hasPricedRows, tryCenter]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      tryCenter();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [containerRef, tryCenter]);

  return useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const { hasPricedRows: priced, scrollMemory: memory } = latest.current;
    if (!priced || element.scrollHeight <= element.clientHeight) return;
    if (place.current.kind !== "placed" || element.scrollTop !== place.current.top) {
      place.current = { kind: "user" };
    }
    if (memory) memory.current.top = element.scrollTop;
  }, [containerRef]);
}
