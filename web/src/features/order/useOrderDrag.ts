import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";
import { createValueStore, type ValueStore } from "../../lib/valueStore";
import { resolveOrderCellAt } from "./nearestCell";
import { type DragOutcome, type DragSource, type DragTarget, judgeDrag } from "./orderRules";

export interface DragView {
  readonly source: DragSource;
  readonly x: number;
  readonly y: number;
  readonly target: DragTarget;
}

export interface DragStart {
  readonly source: DragSource;
  readonly origin: DOMRect | null;
  readonly onMoved?: () => void;
}

export interface OrderDrag {
  readonly views: ValueStore<DragView | null>;
  begin(start: DragStart, event: React.PointerEvent): void;
  abort(): void;
}

const MOVE_THRESHOLD_PX = 4;

const within = (box: DOMRect, x: number, y: number): boolean => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

function targetAt(ladder: HTMLElement, origin: DOMRect | null, x: number, y: number): DragTarget {
  if (origin && within(origin, x, y)) return { kind: "origin" };
  if (!within(ladder.getBoundingClientRect(), x, y)) return { kind: "outside" };
  const resolved = resolveOrderCellAt(ladder, x, y);
  if (resolved === null) return { kind: "ladder" };
  return { kind: "cell", side: resolved.side, price: resolved.price, rowKey: resolved.rowKey };
}

function swallowNextClick(): void {
  const swallow = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

function swallowReleaseClick(): void {
  const onUp = () => {
    window.removeEventListener("pointerdown", cancel, true);
    swallowNextClick();
  };
  const cancel = () => {
    window.removeEventListener("pointerup", onUp);
  };
  window.addEventListener("pointerup", onUp, { once: true });
  window.addEventListener("pointerdown", cancel, { capture: true, once: true });
}

export function useOrderDrag(ladder: RefObject<HTMLElement | null>, onDrop: (source: DragSource, outcome: DragOutcome) => void): OrderDrag {
  const views = useMemo(() => createValueStore<DragView | null>(null), []);
  const stop = useRef<(() => void) | null>(null);
  const aborting = useRef<(() => void) | null>(null);
  const drop = useRef(onDrop);
  useEffect(() => { drop.current = onDrop; });
  useEffect(() => () => stop.current?.(), []);

  const begin = useCallback(({ source, origin, onMoved }: DragStart, event: React.PointerEvent) => {
    if (event.button !== 0 || !ladder.current) return;
    stop.current?.();
    const area = ladder.current;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    let finished = false;
    let target: DragTarget = { kind: "ladder" };
    const finish = (escaped: boolean) => {
      if (finished) return;
      finished = true;
      stop.current?.();
      stop.current = null;
      views.set(null);
      if (!moved) return;
      if (escaped) {
        swallowReleaseClick();
        return;
      }
      swallowNextClick();
      drop.current(source, judgeDrag({ source, target, escaped: false }));
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < MOVE_THRESHOLD_PX) return;
      if (!moved) onMoved?.();
      moved = true;
      target = targetAt(area, origin, e.clientX, e.clientY);
      views.set({ source, x: e.clientX, y: e.clientY, target });
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      finish(false);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      finish(true);
    };
    const onBlur = () => finish(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") finish(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keydown", onKey, true);
    stop.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keydown", onKey, true);
    };
    aborting.current = () => finish(true);
  }, [ladder, views]);

  const abort = useCallback(() => aborting.current?.(), []);

  return useMemo(() => ({ views, begin, abort }), [views, begin, abort]);
}
