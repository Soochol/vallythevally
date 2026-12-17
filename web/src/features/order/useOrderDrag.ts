import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";
import { createValueStore, type ValueStore } from "../../lib/valueStore";
import { type DragView, dragVerdict } from "./dragView";
import { ghostTransform, type Viewport } from "./ghostPlacement";
import { blockedAt, type Box, boxContains, type LadderGeometry, orderCellIn, readLadderGeometry } from "./nearestCell";
import { dragSide, type DragOutcome, type DragSource, type DragTarget, judgeDrag, sameDragTarget } from "./orderRules";

export type { DragView } from "./dragView";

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
export const SLIP_RADIUS_PX = 12;
export const ORIGIN_HALO_PX = 8;

const viewportSize = (): Viewport => ({ width: window.innerWidth, height: window.innerHeight });

interface Point {
  readonly x: number;
  readonly y: number;
}

const grown = (box: Box, by: number): Box => ({ left: box.left - by, right: box.right + by, top: box.top - by, bottom: box.bottom + by });

function targetAt(geometry: LadderGeometry, origin: Box | null, start: Point, { x, y }: Point): DragTarget {
  if (origin && Math.hypot(x - start.x, y - start.y) <= SLIP_RADIUS_PX) return { kind: "origin" };
  if (boxContains(geometry.bounds, x, y)) {
    const resolved = orderCellIn(geometry, x, y);
    if (resolved !== null) return { kind: "cell", ...resolved };
    return { kind: blockedAt(geometry, x, y) ? "origin" : "ladder" };
  }
  return origin && boxContains(grown(origin, ORIGIN_HALO_PX), x, y) ? { kind: "origin" } : { kind: "outside" };
}

const pendingSwallowCleanups = new Set<() => void>();

export function clearOrderDragSwallows(): void {
  for (const clean of [...pendingSwallowCleanups]) clean();
}

function trackSwallowCleanup(teardown: () => void): () => void {
  const clean = () => {
    if (!pendingSwallowCleanups.delete(clean)) return;
    teardown();
  };
  pendingSwallowCleanups.add(clean);
  return clean;
}

function swallowNextClick(): void {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    clean();
  };
  const timer = setTimeout(() => clean(), 0);
  const clean = trackSwallowCleanup(() => {
    clearTimeout(timer);
    window.removeEventListener("click", swallow, true);
  });
  window.addEventListener("click", swallow, { capture: true, once: true });
}

function swallowReleaseClick(): void {
  const onUp = () => {
    clean();
    swallowNextClick();
  };
  const cancel = () => {
    clean();
  };
  const clean = trackSwallowCleanup(() => {
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointerdown", cancel, true);
  });
  window.addEventListener("pointerup", onUp, { once: true });
  window.addEventListener("pointerdown", cancel, { capture: true, once: true });
}

export function useOrderDrag(ladder: RefObject<HTMLElement | null>, onDrop: (source: DragSource, outcome: DragOutcome) => void, canModify = true): OrderDrag {
  const views = useMemo(() => createValueStore<DragView | null>(null), []);
  const active = useRef<ActiveDrag | null>(null);
  const ghost = useRef<HTMLElement | null>(null);
  const drop = useRef(onDrop);
  const amendable = useRef(canModify);
  useEffect(() => { drop.current = onDrop; });
  useEffect(() => { amendable.current = canModify; }, [canModify]);
  useEffect(() => () => active.current?.finish(true), []);

  const begin = useCallback(({ source, origin, onMoved }: DragStart, event: React.PointerEvent) => {
    if (event.button !== 0 || !ladder.current) return;
    active.current?.finish(true);
    const area = ladder.current;
    const root = area.closest<HTMLElement>(".od");
    const modifiable = amendable.current;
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
      const next = targetAt(geometry, origin, start, pointer);
      if (views.get() !== null && sameDragTarget(target, next)) return;
      target = next;
      const view = { source, target, canModify: modifiable };
      mark(view);
      views.set(view);
    };
    const mark = (view: DragView) => {
      area.dataset.dragVerdict = dragVerdict(view);
      if (view.canModify) area.dataset.dragSide = dragSide(source);
      if (root) root.dataset.dragSource = source.kind;
    };
    const unmark = () => {
      delete area.dataset.dragVerdict;
      delete area.dataset.dragSide;
      if (root) delete root.dataset.dragSource;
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
      unmark();
      active.current = null;
      views.set(null);
      if (!moved) return;
      if (escaped) {
        swallowReleaseClick();
        return;
      }
      swallowNextClick();
      drop.current(source, judgeDrag({ source, target, canModify: modifiable, escaped: false }));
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
