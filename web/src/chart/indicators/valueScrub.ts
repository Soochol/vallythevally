import { claimEscape } from "../../ui/topLayer";
import { isUndoKey } from "../settingsHistory";
import type { StepDirection } from "./scrubValue";

export const SCRUB_THRESHOLD_PX = 4;

export interface ValueScrubDrag {
  move(dx: number): void;
  commit(): void;
  cancel(): void;
}

export interface ValueScrubTarget {
  drag(): ValueScrubDrag | null;
  step(direction: StepDirection): void;
  undo?(redo: boolean): void;
}

type Press =
  | { readonly phase: "pressed"; readonly pointerId: number; readonly startX: number }
  | { readonly phase: "dragging"; readonly pointerId: number; readonly startX: number; readonly drag: ValueScrubDrag; dx: number; frame: number }
  | { readonly phase: "cancelled"; readonly pointerId: number };

export function attachValueScrub(element: HTMLElement, target: ValueScrubTarget): () => void {
  let press: Press | null = null;
  let swallowClick = false;

  let releaseEscape: (() => void) | null = null;

  const stopDragging = () => {
    if (press?.phase === "dragging" && press.frame !== 0) cancelAnimationFrame(press.frame);
    delete element.dataset.scrubbing;
    releaseEscape?.();
    releaseEscape = null;
  };

  const release = () => {
    stopDragging();
    press = null;
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("blur", onBlur);
  };

  const abandon = () => {
    if (press?.phase !== "dragging") return;
    stopDragging();
    press.drag.cancel();
    press = { phase: "cancelled", pointerId: press.pointerId };
  };

  const onMove = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId || press.phase === "cancelled") return;
    const dx = event.clientX - press.startX;
    if (press.phase === "pressed") {
      if (Math.abs(dx) < SCRUB_THRESHOLD_PX) return;
      const drag = target.drag();
      if (!drag) return release();
      press = { phase: "dragging", pointerId: press.pointerId, startX: press.startX, drag, dx, frame: 0 };
      swallowClick = true;
      element.dataset.scrubbing = "";
      releaseEscape = claimEscape(abandon);
    }
    press.dx = dx;
    if (press.frame !== 0) return;
    const scheduled = press;
    scheduled.frame = requestAnimationFrame(() => {
      scheduled.frame = 0;
      scheduled.drag.move(scheduled.dx);
    });
  };

  const onUp = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId) return;
    if (press.phase === "dragging") {
      press.drag.move(event.clientX - press.startX);
      press.drag.commit();
    }
    release();
  };

  const onCancel = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId) return;
    abandon();
    release();
  };

  const onBlur = () => {
    abandon();
    release();
  };

  const onDown = (event: PointerEvent) => {
    swallowClick = false;
    if (event.button !== 0 || !event.isPrimary) return;
    release();
    press = { phase: "pressed", pointerId: event.pointerId, startX: event.clientX };
    element.setPointerCapture?.(event.pointerId);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("blur", onBlur);
  };

  const onClick = (event: MouseEvent) => {
    if (!swallowClick) return;
    swallowClick = false;
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const history = isUndoKey(event);
    if (history && target.undo) {
      event.preventDefault();
      event.stopPropagation();
      target.undo(history === "redo");
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    target.step(event.key === "ArrowLeft" ? -1 : 1);
  };

  element.dataset.valueScrub = "";
  element.addEventListener("pointerdown", onDown);
  element.addEventListener("click", onClick, true);
  element.addEventListener("keydown", onKeyDown);
  return () => {
    abandon();
    if (press) release();
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("click", onClick, true);
    element.removeEventListener("keydown", onKeyDown);
    delete element.dataset.valueScrub;
  };
}
