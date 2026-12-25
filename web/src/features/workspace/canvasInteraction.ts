import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { bringToFront, rectsForArea, toggleAlwaysOnTop as toggleCanvasAlwaysOnTop, windowLayers } from "../../layout/canvas/arrange";
import { toRatio, type Area } from "../../layout/canvas/geometry";
import { moveRect, type Guides, type ResizeHandle } from "../../layout/canvas/snap";
import type { WindowId, WindowRef } from "../../layout/kinds";
import type { CanvasPlacement, Rect } from "../../layout/placement";
import { useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { touchWindow } from "../../stores/activeWindow";
import { useUiStore } from "../../stores/ui";
import { useSelectionStore } from "../../stores/selection";
import { visibleWindows } from "../../layout/tucked";
import { landedCanvas, landingPreview, moveLanding, resizeOnCanvas, type LandingPreview, type MoveDrag } from "./canvasDrag";
import { useMaximizeRelease } from "./canvasRelease";
import { closeWindow, tuckWindow } from "./manage";
import { pulseFrame } from "./openWindows";
import { focusWithoutActivation, isProgrammaticFocus } from "./focus";
import type { FrameBindings } from "./WindowFrame";
import { useWindowVisible } from "./windowVisibility";
import {
  applyArrowGeometry,
  ARROWS,
  type GestureCursor,
  type GestureModifiers,
  type GesturePress,
  isInteractiveTarget,
  minimumWindowNotice,
  minSizeFor,
  NO_GUIDES,
  type Point,
  RESIZE_CURSOR,
  topologyOf,
  usePointerGesture,
  windowGrabButton,
} from "./windowGesture";

type Operation = { kind: "move" } | { kind: "resize"; handle: ResizeHandle };
type ActiveDrag = { window: WindowId; operation: Operation };
type Start = { pointer: number; window: WindowState; operation: Operation; point: Point; rect: Rect; area: Area; expected: CanvasPlacement; session: number; topology: string; capture: HTMLElement; stage: HTMLElement; origin: Point };
type Outcome = { next: CanvasPlacement; draft: CanvasPlacement; guides: Guides; limitedBy: WindowId | null; preview: LandingPreview | null; tuck: boolean };
type Maximization = { window: WindowId; base: CanvasPlacement };
export const canvasPanelId = (id: WindowId) => `canvas-panel-${id}`;

export function useCanvasInteraction(canvas: CanvasPlacement, windows: readonly WindowState[], refs: readonly WindowRef[], area: Area) {
  const latest = useRef({ canvas, windows, refs, area });
  latest.current = { canvas, windows, refs, area };
  const pendingRef = useRef<CanvasPlacement | null>(null);
  const [draft, setDraft] = useState<CanvasPlacement | null>(null);
  const [guides, setGuides] = useState(NO_GUIDES);
  const [preview, setPreview] = useState<LandingPreview | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [maximization, setMaximization] = useState<Maximization | null>(null);
  const dragging = activeDrag !== null;
  const dragCursor: GestureCursor | null = activeDrag
    ? activeDrag.operation.kind === "move"
      ? "grabbing"
      : RESIZE_CURSOR[activeDrag.operation.handle]
    : null;
  const activeResize = activeDrag?.operation.kind === "resize" ? { window: activeDrag.window, handle: activeDrag.operation.handle } : null;
  const movingWindow = activeDrag?.operation.kind === "move" ? activeDrag.window : null;
  const maximized = maximization?.base === canvas ? maximization.window : null;
  const visible = useWindowVisible();
  const session = useLayoutStore((s) => s.session);
  const topology = topologyOf(windows);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (dragCursor) root.dataset.canvasCursor = dragCursor;
    else delete root.dataset.canvasCursor;
    return () => {
      delete root.dataset.canvasCursor;
    };
  }, [dragCursor]);

  const valid = (start: Start) => {
    const state = useLayoutStore.getState();
    const now = latest.current;
    const stage = start.capture.closest<HTMLElement>("[data-canvas-stage]");
    return stage?.clientWidth === start.area.w && stage.clientHeight === start.area.h && useUiStore.getState().prefs.placementMode === "canvas" && state.canvasArea?.w === start.area.w && state.canvasArea.h === start.area.h && state.session === start.session && state.layout.placement.canvas === start.expected && topologyOf(visibleWindows(state.layout.windows, state.layout.placement)) === start.topology && now.area.w === start.area.w && now.area.h === start.area.h;
  };

  const windowOf = (id: WindowId) => latest.current.windows.find((window) => window.id === id)!;
  const minSizeOf = (id: WindowId, area: Area) => minSizeFor(windowOf(id), latest.current.refs, area);
  const headHeight = (stage: HTMLElement, id: WindowId) => stage.querySelector<HTMLElement>(`[data-window-header="${id}"]`)?.offsetHeight ?? 0;

  const evaluate = (start: Start, point: Point, { alt }: GestureModifiers): Outcome => {
    const { expected, area, operation } = start;
    const dragged = start.window.id;
    const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
    const boxes = rectsForArea(expected, latest.current.refs, area);
    const front = bringToFront(expected, dragged);
    if (operation.kind === "resize") {
      const rects = new Map(latest.current.windows.map((window) => [window.id, boxes[window.id]!]));
      const resized = resizeOnCanvas({ rects, grabbed: dragged, handle: operation.handle, offset, minSizeOf: (id) => minSizeOf(id, area), area }, alt);
      const next = { ...front, rects: { ...front.rects, ...Object.fromEntries([...resized.rects].map(([id, rect]) => [id, toRatio(rect, area)])) } };
      return { next, draft: next, guides: resized.guides, limitedBy: resized.limitedBy, preview: null, tuck: false };
    }
    const layers = windowLayers(expected);
    const backToFront = latest.current.windows
      .filter((window) => window.id !== dragged)
      .map((window) => ({ id: window.id, rect: boxes[window.id]!, headHeight: headHeight(start.stage, window.id) }))
      .sort((a, b) => (layers.get(a.id) ?? 0) - (layers.get(b.id) ?? 0));
    const others = new Map(backToFront.map((window) => [window.id, window.rect]));
    const moved = moveRect(start.rect, offset, [...others.values()], area);
    const drag: MoveDrag = { pointer: { x: point.x - start.origin.x, y: point.y - start.origin.y }, travelled: Math.hypot(offset.x, offset.y), alt, backToFront, min: minSizeOf(dragged, area), area };
    const landing = moveLanding(drag);
    const landed = { canvas: front, dragged, from: start.rect, moved: moved.rect, others, area };
    const next = landedCanvas({ ...landed, landing });
    const shownPreview = landingPreview(landing, drag, { size: start.rect, headHeight: headHeight(start.stage, dragged) });
    return shownPreview
      ? { next, draft: landedCanvas({ ...landed, landing: { kind: "free" } }), guides: NO_GUIDES, limitedBy: null, preview: shownPreview, tuck: landing.kind === "tuck" }
      : { next, draft: next, guides: moved.guides, limitedBy: null, preview: null, tuck: false };
  };

  const gesture = usePointerGesture<Start>({
    className: "canvas-gesturing",
    classOnPress: true,
    shieldWhilePressed: true,
    suppressOnCancel: true,
    exceedsThreshold: (dx, dy) => Math.hypot(dx, dy) >= 4,
    valid,
    onDrag(start, point, modifiers) {
      const outcome = evaluate(start, point, modifiers);
      pendingRef.current = outcome.next;
      setDraft(outcome.draft);
      setGuides(outcome.guides);
      setPreview(outcome.preview);
      setActiveDrag((now) => (now?.window === start.window.id && now.operation === start.operation ? now : { window: start.window.id, operation: start.operation }));
    },
    onFinish(_start, reason) {
      setDraft(null);
      setGuides(NO_GUIDES);
      setPreview(null);
      setActiveDrag(null);
      if (reason === "cancel") pendingRef.current = null;
    },
    onComplete(start, point, modifiers, wasDragging, accepted) {
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (!accepted || !pending) return;
      const outcome = wasDragging ? evaluate(start, point, modifiers) : null;
      if (outcome?.tuck) {
        tuckWindow(start.window.id);
        return;
      }
      useLayoutStore.getState().commitCanvas({ session: start.session, expected: start.expected, next: outcome?.next ?? pending });
      if (!outcome) return;
      if (start.operation.kind === "move") pulseFrame(start.window.id);
      if (outcome.limitedBy) minimumWindowNotice(windowOf(outcome.limitedBy), start.area, minSizeOf(outcome.limitedBy, start.area));
    },
    onIdleEscape: visible && maximized ? () => setMaximization(null) : undefined,
  });

  useEffect(() => {
    const active = gesture.current();
    if (active.kind !== "idle" && !valid(active.start)) gesture.cancel();
    if (maximization && maximization.base !== canvas) setMaximization(null);
  }, [canvas, session, topology, area.w, area.h, maximization, windows]);

  useEffect(() => { setMaximization(null); }, [session, topology]);
  const releaseRevision = useMaximizeRelease((s) => s.revision);
  useEffect(() => { setMaximization(null); }, [releaseRevision]);

  const choose = (window: WindowState) => {
    touchWindow(window.id);
    if (window.kind === "chart") useSelectionStore.getState().setActiveCell(window.id);
  };
  const toggleAlwaysOnTop = (window: WindowState) => {
    gesture.cancel();
    const state = useLayoutStore.getState();
    const expected = state.layout.placement.canvas;
    if (!expected) return;
    const next = toggleCanvasAlwaysOnTop(expected, window.id);
    if (!state.commitCanvas({ session: state.session, expected, next })) return;
    setMaximization((current) => (current?.base === expected ? { ...current, base: next } : current));
    choose(window);
  };
  const toggleMaximize = (window: WindowState) => {
    gesture.cancel();
    const base = useLayoutStore.getState().layout.placement.canvas;
    if (!base) return;
    choose(window);
    setMaximization((current) => current?.window === window.id && current.base === base ? null : { window: window.id, base });
    focusWithoutActivation(document.querySelector<HTMLElement>(`[data-window-header="${window.id}"]`));
  };
  const press = (event: GesturePress, window: WindowState, operation: Operation) => {
    if (event.button !== 0 || !event.isPrimary || maximized || gesture.current().kind !== "idle") return;
    const grabButton = operation.kind === "move" ? windowGrabButton(event.target) : null;
    if (operation.kind === "move" && grabButton === null && isInteractiveTarget(event.target)) return;
    const state = useLayoutStore.getState();
    if (state.layout.placement.canvas !== canvas) return;
    event.preventDefault();
    event.stopPropagation();
    focusWithoutActivation(grabButton ?? document.querySelector<HTMLElement>(`[data-window-header="${window.id}"]`));
    const rect = rectsForArea(canvas, refs, area)[window.id]!;
    const capture = grabButton ?? (event.currentTarget as HTMLElement);
    const stage = capture.closest<HTMLElement>("[data-canvas-stage]");
    if (!stage) return;
    const { left, top } = stage.getBoundingClientRect();
    const start: Start = { pointer: event.pointerId, window, operation, point: { x: event.clientX, y: event.clientY }, rect, area, expected: canvas, session: state.session, topology, capture, stage, origin: { x: left, y: top } };
    const next = bringToFront(canvas, window.id);
    pendingRef.current = next;
    setDraft(next);
    gesture.begin(start);
    choose(window);
  };
  const keyHeader = (event: KeyboardEvent<HTMLDivElement>, window: WindowState) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Escape" && maximized) { event.preventDefault(); setMaximization(null); return; }
    if (event.key === "Enter") { event.preventDefault(); toggleMaximize(window); return; }
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); closeWindow(window.id, windowName(useLayoutStore.getState().layout.windows, window)); return; }
    const offset = ARROWS[event.key];
    if (!offset || event.altKey || event.ctrlKey || event.metaKey || maximized) return;
    event.preventDefault();
    const boxes = rectsForArea(canvas, refs, area);
    const others = windows.filter((candidate) => candidate.id !== window.id).map((candidate) => boxes[candidate.id]!);
    const minSize = minSizeFor(window, refs, area);
    const result = applyArrowGeometry(boxes[window.id]!, window, others, area, offset, event.shiftKey, minSize);
    const front = bringToFront(canvas, window.id);
    useLayoutStore.getState().commitCanvas({ session, expected: canvas, next: { ...front, rects: { ...front.rects, [window.id]: toRatio(result.rect, area) } } });
    choose(window);
    if (result.atMinimum) minimumWindowNotice(window, area, minSize);
  };
  const bindings = (window: WindowState): FrameBindings => ({
    activate: (event) => {
      const target = event.target;
      if (!maximized && windowGrabButton(target)) { press(event, window, { kind: "move" }); return; }
      if (target instanceof Element && (target.closest("[data-resize-handle], [data-skip-canvas-activate]") || (target.closest("[data-window-header]") && !target.closest("button")))) return;
      choose(window);
      if (maximized) return;
      const state = useLayoutStore.getState();
      state.commitCanvas({ session: state.session, expected: canvas, next: bringToFront(canvas, window.id) });
    },
    header: {
      onFocus: (event) => {
        if (isProgrammaticFocus(event.target) || !(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible") || gesture.current().kind !== "idle") return;
        const state = useLayoutStore.getState();
        const expected = state.layout.placement.canvas;
        if (!expected) return;
        choose(window);
        if (maximized) return;
        state.commitCanvas({ session: state.session, expected, next: bringToFront(expected, window.id) });
      },
      onPointerDown: (event) => press(event, window, { kind: "move" }),
      onDoubleClick: (event) => { if (!(event.target instanceof Element && event.target.closest("button, [popover]"))) toggleMaximize(window); },
      onKeyDown: (event) => keyHeader(event, window),
      onLostPointerCapture: () => gesture.cancel(),
    },
    resize: (handle) => (event) => press(event, window, { kind: "resize", handle }),
  });
  return { shown: draft ?? canvas, guides, preview, dragging, dragCursor, activeResize, movingWindow, maximized, toggleMaximize, toggleAlwaysOnTop, bindings };
}
