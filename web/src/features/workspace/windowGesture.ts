import { useEffect, useRef } from "react";
import { effectiveMinWindowSize, type Area, type Size } from "../../layout/canvas/geometry";
import { moveRect, resizeRect, type Guides, type ResizeHandle } from "../../layout/canvas/snap";
import type { WindowRef } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import { currentWatchMinWidth, useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { ladderDensity } from "../../stores/ui";
import { watchPointerCapture } from "./pointerCapture";

export type Point = { x: number; y: number };
export type GestureCursor = "grabbing" | "move" | "ns-resize" | "ew-resize" | "nwse-resize" | "nesw-resize" | "col-resize" | "row-resize";

export const RESIZE_CURSOR: Readonly<Record<ResizeHandle, GestureCursor>> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
};

export const NO_GUIDES: Guides = { x: null, y: null };

export const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -16, y: 0 },
  ArrowRight: { x: 16, y: 0 },
  ArrowUp: { x: 0, y: -16 },
  ArrowDown: { x: 0, y: 16 },
};

export const topologyOf = (windows: readonly WindowState[]): string => windows.map((window) => window.id).join("\n");

export type GesturePress = Pick<globalThis.PointerEvent, "button" | "isPrimary" | "pointerId" | "clientX" | "clientY" | "target" | "preventDefault" | "stopPropagation"> & { readonly currentTarget: EventTarget | null };

export const windowGrabButton = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>("[data-window-grab]:not([aria-expanded=true])") : null;

export const isInteractiveTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("button, input, a, select") !== null;

function fallbackMinSize(window: WindowState, area: Area): Size {
  const minWidth = window.kind === "watchlist" ? currentWatchMinWidth(window.grid) : undefined;
  return effectiveMinWindowSize(window.kind, area, ladderDensity(), minWidth);
}

export function minSizeFor(window: WindowState, refs: readonly WindowRef[], area: Area): Size {
  const ref = refs.find((candidate) => candidate.id === window.id);
  return effectiveMinWindowSize(window.kind, area, ref?.ladderDensity ?? ladderDensity(), ref?.minWidth);
}

export function minimumWindowNotice(window: WindowState, area: Area, minSize?: Size): void {
  const min = minSize ?? fallbackMinSize(window, area);
  useSelectionStore
    .getState()
    .showToast(`${windowName(useLayoutStore.getState().layout.windows, window)} 창은 ${Math.round(min.w)}×${Math.round(min.h)}보다 작게 줄일 수 없습니다`);
}

export function applyArrowGeometry(
  rect: Rect,
  window: WindowState,
  others: readonly Rect[],
  area: Area,
  offset: Point,
  resize: boolean,
  minSize?: Size,
): { rect: Rect; guides: Guides; atMinimum: boolean } {
  if (resize) {
    const handle: ResizeHandle = offset.x ? "e" : "s";
    return resizeRect(rect, handle, offset, minSize ?? fallbackMinSize(window, area), others, area);
  }
  return { ...moveRect(rect, offset, others, area), atMinimum: false };
}

export interface PointerGestureStart {
  readonly pointer: number;
  readonly point: Point;
  readonly capture: Pick<HTMLElement, "setPointerCapture" | "hasPointerCapture" | "releasePointerCapture">;
}

export interface PointerGestureHost {
  readonly doc: Pick<Document, "addEventListener" | "removeEventListener"> & {
    readonly documentElement: { readonly classList: Pick<DOMTokenList, "add" | "remove"> };
  };
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  watchCapture(
    target: PointerGestureStart["capture"],
    pointer: number,
    stillActive: () => boolean,
    onLost: () => void,
  ): void;
  isPointerEvent(event: Event): event is globalThis.PointerEvent;
}

const BROWSER_HOST: PointerGestureHost = {
  get doc() {
    return document;
  },
  get win() {
    return window;
  },
  watchCapture(target, pointer, stillActive, onLost) {
    watchPointerCapture(target as Element, pointer, stillActive, onLost);
  },
  isPointerEvent(event): event is globalThis.PointerEvent {
    return event instanceof globalThis.PointerEvent;
  },
};

export type GestureModifiers = { readonly shift: boolean; readonly alt: boolean };

const modifiersOf = (event: { readonly shiftKey: boolean; readonly altKey: boolean }): GestureModifiers => ({ shift: event.shiftKey, alt: event.altKey });

const MODIFIER_OF_KEY: Readonly<Partial<Record<string, keyof GestureModifiers>>> = { Shift: "shift", Alt: "alt" };

export type ActiveGesture<Start extends PointerGestureStart> =
  | { readonly kind: "idle" }
  | { readonly kind: "pressed"; readonly start: Start }
  | { readonly kind: "dragging"; readonly start: Start; readonly point: Point; readonly modifiers: GestureModifiers };

export interface PointerGestureConfig<Start extends PointerGestureStart> {
  readonly className: string;
  readonly classOnPress: boolean;
  readonly shieldWhilePressed: boolean;
  readonly suppressOnCancel: boolean;
  readonly exceedsThreshold: (dx: number, dy: number) => boolean;
  readonly preventUp?: (start: Start, wasDragging: boolean) => boolean;
  readonly valid: (start: Start) => boolean;
  readonly onDrag: (start: Start, point: Point, modifiers: GestureModifiers) => void;
  readonly onComplete: (start: Start, point: Point, modifiers: GestureModifiers, wasDragging: boolean, accepted: boolean) => void;
  readonly onFinish: (start: Start, reason: "complete" | "cancel") => void;
  readonly onIdleEscape?: () => void;
}

export interface PointerGestureController<Start extends PointerGestureStart> {
  attach(): () => void;
  begin(start: Start): void;
  cancel(): void;
  current(): ActiveGesture<Start>;
  lostCapture(pointerId: number): void;
}

const BLOCKED_EVENTS = ["pointerdown", "click", "dblclick", "contextmenu", "wheel"] as const;

export function createPointerGesture<Start extends PointerGestureStart>(
  readConfig: () => PointerGestureConfig<Start>,
  host: PointerGestureHost = BROWSER_HOST,
): PointerGestureController<Start> {
  let state: ActiveGesture<Start> = { kind: "idle" };
  let suppressedPointer: number | null = null;
  let altReleaseOwed = false;

  const finish = (reason: "complete" | "cancel") => {
    const config = readConfig();
    const previous = state;
    state = { kind: "idle" };
    host.doc.documentElement.classList.remove(config.className);
    if (previous.kind === "idle") return;
    if (previous.kind === "dragging" && previous.modifiers.alt) altReleaseOwed = true;
    if (previous.kind === "dragging" || (reason === "cancel" && config.suppressOnCancel)) {
      suppressedPointer = previous.start.pointer;
    }
    if (previous.start.capture.hasPointerCapture(previous.start.pointer)) {
      previous.start.capture.releasePointerCapture(previous.start.pointer);
    }
    config.onFinish(previous.start, reason);
  };

  const cancel = () => {
    if (state.kind !== "idle") finish("cancel");
  };

  return {
    attach() {
      const onMove = (raw: Event) => {
        const event = raw as globalThis.PointerEvent;
        const active = state;
        if (active.kind === "idle" || active.start.pointer !== event.pointerId) return;
        const config = readConfig();
        if (config.shieldWhilePressed) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        if (!config.valid(active.start)) {
          finish("cancel");
          return;
        }
        const dx = event.clientX - active.start.point.x;
        const dy = event.clientY - active.start.point.y;
        if (active.kind === "pressed" && !config.exceedsThreshold(dx, dy)) return;
        if (!config.shieldWhilePressed) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        const point = { x: event.clientX, y: event.clientY };
        const modifiers = modifiersOf(event);
        state = { kind: "dragging", start: active.start, point, modifiers };
        host.doc.documentElement.classList.add(config.className);
        config.onDrag(active.start, point, modifiers);
      };

      const onUp = (raw: Event) => {
        const event = raw as globalThis.PointerEvent;
        const active = state;
        if (active.kind === "idle" || active.start.pointer !== event.pointerId) return;
        const config = readConfig();
        const wasDragging = active.kind === "dragging";
        const accepted = config.valid(active.start);
        const point = { x: event.clientX, y: event.clientY };
        if (config.preventUp ? config.preventUp(active.start, wasDragging) : true) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        finish("complete");
        config.onComplete(active.start, point, modifiersOf(event), wasDragging, accepted);
      };

      const onCancelPointer = (raw: Event) => {
        const event = raw as globalThis.PointerEvent;
        const active = state;
        if (active.kind !== "idle" && active.start.pointer === event.pointerId) cancel();
      };

      const onKey = (raw: Event) => {
        const event = raw as globalThis.KeyboardEvent;
        const config = readConfig();
        const active = state;
        if (active.kind === "idle") {
          if (altReleaseOwed && event.type === "keyup" && event.key === "Alt") {
            altReleaseOwed = false;
            event.preventDefault();
          }
          if (event.type === "keydown" && event.key === "Escape" && config.onIdleEscape) {
            event.preventDefault();
            event.stopImmediatePropagation();
            config.onIdleEscape();
          }
          return;
        }
        const modifier = MODIFIER_OF_KEY[event.key];
        const retrack = () => {
          if (active.kind !== "dragging" || !modifier) return;
          const modifiers = { ...active.modifiers, [modifier]: event.type === "keydown" };
          state = { ...active, modifiers };
          config.onDrag(active.start, active.point, modifiers);
        };
        if (config.shieldWhilePressed) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.key === "Escape") cancel();
          else retrack();
          return;
        }
        if (!config.valid(active.start)) {
          cancel();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          cancel();
          return;
        }
        if (active.kind === "dragging") {
          retrack();
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };

      const onShield = (event: Event) => {
        const config = readConfig();
        if (event.type === "pointerdown") {
          if (config.shieldWhilePressed) {
            if (state.kind === "idle") suppressedPointer = null;
          } else if (host.isPointerEvent(event) && event.pointerId === suppressedPointer) {
            suppressedPointer = null;
          }
        }
        const trailing =
          event.type === "click" &&
          host.isPointerEvent(event) &&
          event.pointerId === suppressedPointer &&
          event.detail > 0;
        if (trailing) suppressedPointer = null;
        const blocking = config.shieldWhilePressed ? state.kind !== "idle" : state.kind === "dragging";
        if (!blocking && !trailing) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };

      const { doc, win } = host;
      doc.addEventListener("pointermove", onMove, { capture: true, passive: false });
      doc.addEventListener("pointerup", onUp, true);
      doc.addEventListener("pointercancel", onCancelPointer, true);
      doc.addEventListener("keydown", onKey, true);
      doc.addEventListener("keyup", onKey, true);
      for (const type of BLOCKED_EVENTS) doc.addEventListener(type, onShield, { capture: true, passive: false });
      win.addEventListener("blur", cancel);

      return () => {
        cancel();
        doc.removeEventListener("pointermove", onMove, true);
        doc.removeEventListener("pointerup", onUp, true);
        doc.removeEventListener("pointercancel", onCancelPointer, true);
        doc.removeEventListener("keydown", onKey, true);
        doc.removeEventListener("keyup", onKey, true);
        for (const type of BLOCKED_EVENTS) doc.removeEventListener(type, onShield, true);
        win.removeEventListener("blur", cancel);
      };
    },
    begin(start) {
      const config = readConfig();
      state = { kind: "pressed", start };
      if (config.classOnPress) host.doc.documentElement.classList.add(config.className);
      start.capture.setPointerCapture(start.pointer);
      host.watchCapture(
        start.capture,
        start.pointer,
        () => state.kind !== "idle" && state.start === start,
        cancel,
      );
    },
    cancel,
    current: () => state,
    lostCapture(pointerId) {
      if (state.kind !== "idle" && state.start.pointer === pointerId) cancel();
    },
  };
}

export function usePointerGesture<Start extends PointerGestureStart>(
  config: PointerGestureConfig<Start>,
): PointerGestureController<Start> {
  const configRef = useRef(config);
  configRef.current = config;
  const controllerRef = useRef<PointerGestureController<Start> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createPointerGesture(() => configRef.current);
  }
  useEffect(() => controllerRef.current!.attach(), []);
  return controllerRef.current;
}
