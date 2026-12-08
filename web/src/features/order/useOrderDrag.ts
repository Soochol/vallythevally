import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";
import { createValueStore, type ValueStore } from "../../lib/valueStore";
import { ghostTransform, type Viewport } from "./ghostPlacement";
import { boxContains, type LadderGeometry, orderCellIn, readLadderGeometry } from "./nearestCell";
import { type DragOutcome, type DragSource, type DragTarget, judgeDrag, sameDragTarget } from "./orderRules";

export interface DragView {
  readonly source: DragSource;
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
  attachGhost(node: HTMLElement | null): void;
  remeasure(): void;
}

interface ActiveDrag {
  finish(escaped: boolean): void;
  place(): void;
  remeasure(): void;
}

const MOVE_THRESHOLD_PX = 4;

const viewportSize = (): Viewport => ({ width: window.innerWidth, height: window.innerHeight });

function targetAt(geometry: LadderGeometry, origin: DOMRect | null, x: number, y: number): DragTarget {
  if (origin && boxContains(origin, x, y)) return { kind: "origin" };
  if (!boxContains(geometry.bounds, x, y)) return { kind: "outside" };
  const resolved = orderCellIn(geometry, x, y);
  return resolved === null ? { kind: "ladder" } : { kind: "cell", ...resolved };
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
  const active = useRef<ActiveDrag | null>(null);
  const ghost = useRef<HTMLElement | null>(null);
  const drop = useRef(onDrop);
  useEffect(() => { drop.current = onDrop; });
  useEffect(() => () => active.current?.finish(true), []);

  const begin = useCallback(({ source, origin, onMoved }: DragStart, event: React.PointerEvent) => {
    if (event.button !== 0 || !ladder.current) return;
    active.current?.finish(true);
    const area = ladder.current;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    let pointer = start;
    let viewport = viewportSize();
    let geometry: LadderGeometry | null = null;
    let target: DragTarget = { kind: "ladder" };
    let frame = 0;
    let moved = false;
    let finished = false;
    let observed = false;
    const retarget = () => {
      geometry ??= readLadderGeometry(area);
      const next = targetAt(geometry, origin, pointer.x, pointer.y);
      if (views.get() !== null && sameDragTarget(target, next)) return;
      target = next;
      views.set({ source, target });
    };
    const place = () => {
      if (ghost.current) ghost.current.style.transform = ghostTransform(pointer.x, pointer.y, viewport);
    };
    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        retarget();
        place();
      });
    };
    const remeasure = () => {
      geometry = null;
      if (moved) schedule();
    };
    const finish = (escaped: boolean) => {
      if (finished) return;
      finished = true;
      if (moved && !escaped) retarget();
      detach();
      active.current = null;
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
      pointer = { x: e.clientX, y: e.clientY };
      retarget();
      schedule();
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(false);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(true);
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
    const onResize = () => {
      viewport = viewportSize();
      remeasure();
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(area)) remeasure();
    };
    const resized = new ResizeObserver(() => {
      if (observed) remeasure();
      observed = true;
    });
    const detach = () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keydown", onKey, true);
    };
    resized.observe(area);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keydown", onKey, true);
    active.current = { finish, place, remeasure };
  }, [ladder, views]);

  const abort = useCallback(() => active.current?.finish(true), []);
  const remeasure = useCallback(() => active.current?.remeasure(), []);
  const attachGhost = useCallback((node: HTMLElement | null) => {
    ghost.current = node;
    if (node === null) return;
    node.showPopover();
    active.current?.place();
  }, []);

  return useMemo(() => ({ views, begin, abort, attachGhost, remeasure }), [views, begin, abort, attachGhost, remeasure]);
}
