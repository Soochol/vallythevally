import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef } from "react";
import { PHONE_QUERY } from "../lib/media";

const DISMISS_DISTANCE = 80;
const FLICK_MIN_DISTANCE = 24;
const FLICK_VELOCITY = 0.5;
const BODY_DRAG_SLOP = 8;
const INTERACTIVE_TARGET = "button, a, input, select, textarea, [role='button'], [role='tab'], [role='slider'], [role='switch'], [contenteditable='true']";

type DragZone = "handle" | "header" | "body";

export function shouldDismissSheet(distance: number, velocityPxPerMs: number): boolean {
  return distance >= DISMISS_DISTANCE || (distance >= FLICK_MIN_DISTANCE && velocityPxPerMs >= FLICK_VELOCITY);
}

function hasScrolledAncestor(target: Element, boundary: HTMLElement): boolean {
  let node: Element | null = target;
  while (node) {
    if (node.scrollTop > 0) return true;
    if (node === boundary) break;
    node = node.parentElement;
  }
  return false;
}

function resolveDragZone(target: EventTarget | null, panel: HTMLElement): DragZone | null {
  if (!(target instanceof Element) || !panel.contains(target)) return null;
  if (target.closest("[role='dialog'], [role='alertdialog']") !== panel) return null;
  if (target.closest("[data-sheet-handle]") !== null) return "handle";
  if (target.closest(INTERACTIVE_TARGET) !== null) return null;
  if (target.closest(".ui-dialog-head, [data-sheet-header]") !== null) return "header";
  if (hasScrolledAncestor(target, panel)) return null;
  return "body";
}

export function useSheetDrag(
  panelRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onClose: (reason?: "escape" | "outside") => void,
): (event: ReactPointerEvent<HTMLDivElement>) => void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const abortRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    abortRef.current?.();
  }, []);

  return useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!enabled) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (typeof window === "undefined" || !window.matchMedia(PHONE_QUERY).matches) return;
      const panel = panelRef.current;
      if (!panel) return;
      const zone = resolveDragZone(event.target, panel);
      if (zone === null) return;

      abortRef.current?.();
      const originTarget = event.target as Element;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const startTime = event.timeStamp || performance.now();
      let active = zone === "handle";
      let latestDy = 0;
      let prevY = startY;
      let prevTime = startTime;
      let lastY = startY;
      let lastTime = startTime;
      let rafId: number | null = null;

      if (active) panel.dataset.dragging = "";

      const flushTransform = () => {
        rafId = null;
        panel.style.transform = latestDy > 0 ? `translateY(${latestDy}px)` : "";
      };

      const scheduleTransform = () => {
        if (rafId !== null) return;
        rafId = requestAnimationFrame(flushTransform);
      };

      const cleanup = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        delete panel.dataset.dragging;
        panel.style.transform = "";
        if (abortRef.current === cleanup) abortRef.current = null;
      };

      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!active) {
          if (dy < -BODY_DRAG_SLOP || (Math.abs(dx) > BODY_DRAG_SLOP && Math.abs(dx) >= dy)) {
            cleanup();
            return;
          }
          if (dy <= BODY_DRAG_SLOP) return;
          if (zone === "body" && hasScrolledAncestor(originTarget, panel)) {
            cleanup();
            return;
          }
          active = true;
          panel.dataset.dragging = "";
        }
        const now = moveEvent.timeStamp || performance.now();
        if (now - lastTime >= 8) {
          prevY = lastY;
          prevTime = lastTime;
          lastY = moveEvent.clientY;
          lastTime = now;
        }
        latestDy = Math.max(0, dy);
        scheduleTransform();
      };

      const onUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        const dy = Math.max(0, upEvent.clientY - startY);
        const now = upEvent.timeStamp || performance.now();
        const dt = now - prevTime;
        const velocity = dt > 0 ? (upEvent.clientY - prevY) / dt : 0;
        const dismiss = active && shouldDismissSheet(dy, velocity);
        cleanup();
        if (dismiss) closeRef.current("outside");
      };

      const onCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        cleanup();
      };

      abortRef.current = cleanup;
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [enabled, panelRef],
  );
}
