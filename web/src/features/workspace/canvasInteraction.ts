import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { bringToFront, rectsForArea, toggleAlwaysOnTop as toggleCanvasAlwaysOnTop, windowLayers } from "../../layout/canvas/arrange";
import { SNAP_DISTANCE, WINDOW_GAP, spanOf, acrossOf, toRatio, type Area } from "../../layout/canvas/geometry";
import { edgeZoneAt, singleSide, type EdgeZone } from "../../layout/canvas/grabZone";
import { cornerPoint, distanceTo, findCanvasJunctions, linkedHandles, type JunctionGrab, type JunctionMember } from "../../layout/canvas/junction";
import { sharedEdge, sharedLines, type SharedEdges } from "../../layout/canvas/sharedEdge";
import { moveRect, type Guides, type ResizeHandle } from "../../layout/canvas/snap";
import type { WindowId, WindowRef } from "../../layout/kinds";
import type { CanvasPlacement, Rect } from "../../layout/placement";
import { useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { touchWindow } from "../../stores/activeWindow";
import { useUiStore } from "../../stores/ui";
import { useSelectionStore } from "../../stores/selection";
import { visibleWindows } from "../../layout/tucked";
import { landedCanvas, landingPreview, moveLanding, resizeOnCanvas, type LandingPreview, type MoveDrag } from "./canvasDrag";
import { cornerBar, meetingPoint, type CornerBar, type EdgeGrip } from "./edgeBars";
import { yieldToScrollThumb } from "./scrollThumb";
import type { JunctionHover } from "./CanvasJunctionHandle";
import type { LightLine } from "./FlowingLight";
import { glideFrames } from "./moveLight";
import { useMaximizeRelease } from "./canvasRelease";
import { registerEnlarger } from "./windowKeyTargets";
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

type Operation = { kind: "move" } | { kind: "resize"; handle: ResizeHandle; zone: EdgeZone; junction?: { key: string; grab: JunctionGrab } };
type ActiveDrag = { window: WindowId; operation: Operation; alone: boolean };
type Start = { pointer: number; window: WindowState; operation: Operation; point: Point; rect: Rect; area: Area; expected: CanvasPlacement; session: number; topology: string; capture: HTMLElement; stage: HTMLElement; origin: Point };
type Outcome = { next: CanvasPlacement; draft: CanvasPlacement; guides: Guides; limitedBy: WindowId | null; preview: LandingPreview | null; tuck: boolean };
type EdgeHover = { window: WindowId; handle: ResizeHandle; at: Point; zone: EdgeZone; alone: boolean };
type CornerMember = Pick<JunctionMember, "window" | "handle">;
type Lighting = { lit: ReadonlyMap<WindowId, ResizeHandle>; grip: EdgeGrip | null; cornerBars: readonly CornerBar[]; raised: boolean; joined: LightLine | null; changing: ReadonlySet<WindowId> | null; edgeZone: { window: WindowId; handle: ResizeHandle; zone: EdgeZone } | null };
type Maximization = { window: WindowId; base: CanvasPlacement };
const LINGER_MS = 200;
const LINGER_GRACE_MS = 80;
const NOTHING_LIT: ReadonlyMap<WindowId, ResizeHandle> = new Map();
const CORNER_REACH = 24;
const SHARED_CURSOR = { x: "col-resize", y: "row-resize" } as const;
const resizesAlone = (operation: Operation, alt: boolean): boolean => alt || (operation.kind === "resize" && operation.zone === "window");
export const canvasPanelId = (id: WindowId) => `canvas-panel-${id}`;

export function useCanvasInteraction(canvas: CanvasPlacement, windows: readonly WindowState[], refs: readonly WindowRef[], area: Area) {
  const latest = useRef({ canvas, windows, refs, area });
  latest.current = { canvas, windows, refs, area };
  const pendingRef = useRef<CanvasPlacement | null>(null);
  const [draft, setDraft] = useState<CanvasPlacement | null>(null);
  const [guides, setGuides] = useState(NO_GUIDES);
  const [preview, setPreview] = useState<LandingPreview | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [dragPoint, setDragPoint] = useState<Point>({ x: 0, y: 0 });
  const [stopped, setStopped] = useState<WindowId | null>(null);
  const [edgeHover, setEdgeHover] = useState<EdgeHover | null>(null);
  const [edgePress, setEdgePress] = useState<Omit<EdgeHover, "zone"> | null>(null);
  const [junctionPress, setJunctionPress] = useState<JunctionHover | null>(null);
  const [lingering, setLingering] = useState(false);
  const [maximization, setMaximization] = useState<Maximization | null>(null);
  const [parted, setParted] = useState(false);
  const dragging = activeDrag !== null;
  const [junctionHover, setJunctionHover] = useState<JunctionHover | null>(null);
  const activeResize = activeDrag?.operation.kind === "resize" ? { window: activeDrag.window, handle: activeDrag.operation.handle } : null;
  const grabbedJunction = activeDrag?.operation.kind === "resize" ? activeDrag.operation.junction ?? null : null;
  const movingWindow = activeDrag?.operation.kind === "move" ? activeDrag.window : null;
  const maximized = maximization?.base === canvas ? maximization.window : null;
  const settledBoxes = rectsForArea(canvas, refs, area);
  const settledRects = new Map(windows.map((window) => [window.id, settledBoxes[window.id]!]));
  const junctions = maximized || movingWindow ? [] : findCanvasJunctions(settledRects);
  const hoveredJunction = !dragging && junctions.some(({ key }) => key === junctionHover?.key) ? junctionHover : null;
  const overEdge = edgeHover !== null || hoveredJunction !== null;
  useEffect(() => {
    const timer = setTimeout(() => setLingering(overEdge), overEdge ? LINGER_MS : LINGER_GRACE_MS);
    return () => clearTimeout(timer);
  }, [overEdge]);
  const junctionShift = (): Point => {
    if (!grabbedJunction || !draft) return { x: 0, y: 0 };
    const { window, handle } = activeDrag?.alone ? grabbedJunction.grab.near : grabbedJunction.grab.corner;
    const from = cornerPoint(settledBoxes[window]!, handle);
    const now = cornerPoint(rectsForArea(draft, refs, area)[window]!, handle);
    return { x: now.x - from.x, y: now.y - from.y };
  };
  const lighting = (): Lighting => {
    const dark: Lighting = { lit: NOTHING_LIT, grip: null, cornerBars: [], raised: false, joined: null, changing: null, edgeZone: null };
    if (maximized || movingWindow) return dark;
    const boxes = draft ? rectsForArea(draft, refs, area) : settledBoxes;
    const rects = new Map(windows.map((window) => [window.id, boxes[window.id]!]));
    const lineAlong = (edges: SharedEdges, at: Point): LightLine | undefined =>
      sharedLines(rects, edges).map((line) => ({ ...line, at: line.axis === "x" ? at.y : at.x, full: guides[line.axis] !== null }))[0];
    const stoppedLight = (edges: SharedEdges) => {
      const handle = stopped === null ? undefined : linkedHandles(edges).get(stopped);
      return stopped !== null && handle ? new Map([[stopped, handle]]) : NOTHING_LIT;
    };
    const cornerLighting = (own: CornerMember, edges: SharedEdges, members: readonly CornerMember[], alone: boolean, held: boolean): Lighting => {
      const placedIn = (from: ReadonlyMap<WindowId, Rect>) => members.map((member) => ({ ...member, rect: from.get(member.window)! }));
      const meeting = meetingPoint(placedIn(alone ? settledRects : rects));
      const changing = new Set([own.window, ...(alone ? [] : linkedHandles(edges).keys())]);
      return {
        ...dark,
        lit: stopped === own.window ? new Map([[own.window, own.handle]]) : alone ? NOTHING_LIT : stoppedLight(edges),
        cornerBars: !held && !lingering ? [] : placedIn(rects).filter(({ window }) => !alone || window === own.window).map(({ window, handle, rect }) => ({ window, ...cornerBar(rect, handle, meeting) })),
        raised: held && changing.size === 1,
        changing: held ? changing : null,
      };
    };
    const pressedJunction = grabbedJunction ? { ...grabbedJunction, alone: activeDrag!.alone } : junctionPress;
    const junction = pressedJunction ?? hoveredJunction;
    const met = junction && junctions.find(({ key }) => key === junction.key);
    if (met) return cornerLighting(junction.grab.near, junction.grab.corner.edges, met.members, junction.alone, pressedJunction !== null);
    const edge = activeResize ? { ...activeResize, at: dragPoint, alone: activeDrag!.alone } : dragging ? null : edgePress ?? edgeHover;
    if (!edge || !settledRects.has(edge.window)) return dark;
    const own = activeResize ? new Map([[edge.window, edge.handle]]) : NOTHING_LIT;
    const single = singleSide(edge.handle);
    const settledEdges = sharedEdge(settledRects, edge.window, edge.handle);
    const rejoined = edge.alone && parted && single !== null && guides[single.axis] !== null ? sharedEdge(rects, edge.window, edge.handle) : null;
    const held = activeResize !== null || edgePress !== null;
    if (!single) {
      const own = { window: edge.window, handle: edge.handle };
      const meetsAt = junctions.find(({ corners }) => corners.some(({ window, handle }) => window === own.window && handle === own.handle));
      const point = cornerPoint(settledRects.get(own.window)!, own.handle);
      const beside = [...linkedHandles(settledEdges)]
        .filter(([window]) => window !== own.window && distanceTo(settledRects.get(window)!, point) <= CORNER_REACH)
        .map(([window, handle]) => ({ window, handle }));
      return cornerLighting(own, settledEdges, meetsAt?.members ?? [own, ...beside], edge.alone, held);
    }
    const { axis, side } = single;
    const linked = edge.alone ? null : settledEdges[axis];
    const rect = rects.get(edge.window)!;
    const span = spanOf(rect, axis);
    const across = spanOf(rect, acrossOf(axis));
    const ownEdge = side === "start" ? span.start : span.start + span.size;
    const [line] = linked ? sharedLines(rects, settledEdges) : [];
    const outside = side === "start" ? -WINDOW_GAP / 2 : WINDOW_GAP / 2;
    return {
      lit: linked ? stoppedLight(settledEdges) : stopped === edge.window ? own : NOTHING_LIT,
      grip: !held && !lingering ? null : {
        axis,
        side,
        shared: linked !== null,
        edge: ownEdge,
        middle: line?.center ?? ownEdge + outside,
        at: axis === "x" ? edge.at.y : edge.at.x,
        start: line?.start ?? across.start,
        length: line?.length ?? across.size,
      },
      cornerBars: [],
      raised: held && linked === null,
      joined: rejoined?.[axis] ? lineAlong(rejoined, edge.at) ?? null : null,
      changing: held ? new Set(linked ? [...linked.before, ...linked.after] : [edge.window]) : null,
      edgeZone: settledEdges[axis] ? { window: edge.window, handle: edge.handle, zone: edge.alone ? "window" : "shared" } : null,
    };
  };
  const light = lighting();
  const dragCursor = ((): GestureCursor | null => {
    if (!activeDrag) return null;
    const { operation } = activeDrag;
    if (operation.kind === "move") return "grabbing";
    if (operation.junction) return "move";
    const single = singleSide(operation.handle);
    return single && light.edgeZone?.zone === "shared" ? SHARED_CURSOR[single.axis] : RESIZE_CURSOR[operation.handle];
  })();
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
    const lone = alt && operation.kind === "resize" && operation.junction ? operation.junction.grab.near : null;
    const dragged = lone?.window ?? start.window.id;
    const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
    const boxes = rectsForArea(expected, latest.current.refs, area);
    const front = bringToFront(expected, dragged);
    if (operation.kind === "resize") {
      const rects = new Map(latest.current.windows.map((window) => [window.id, boxes[window.id]!]));
      const resized = resizeOnCanvas({ rects, grabbed: dragged, handle: lone?.handle ?? operation.handle, offset, minSizeOf: (id) => minSizeOf(id, area), area }, resizesAlone(operation, alt));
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
    const shownPreview = landingPreview(landing, drag, { size: start.rect, headHeight: headHeight(start.stage, dragged), grabX: start.point.x - start.origin.x - start.rect.x });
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
      setStopped(outcome.limitedBy);
      setDragPoint({ x: point.x - start.origin.x, y: point.y - start.origin.y });
      setParted((now) => now || Math.hypot(point.x - start.point.x, point.y - start.point.y) > SNAP_DISTANCE);
      const alone = resizesAlone(start.operation, modifiers.alt);
      setActiveDrag((now) => (now?.window === start.window.id && now.operation === start.operation && now.alone === alone ? now : { window: start.window.id, operation: start.operation, alone }));
    },
    onFinish(_start, reason) {
      setDraft(null);
      setGuides(NO_GUIDES);
      setPreview(null);
      setStopped(null);
      setParted(false);
      setEdgeHover(null);
      setEdgePress(null);
      setJunctionPress(null);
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
      if (outcome?.preview) {
        const { inset, w, h } = outcome.preview.carried;
        glideFrames(start.stage, { window: start.window.id, inset, w, h });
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
  const enlarge = useRef<(id: WindowId) => void>(() => {});
  enlarge.current = (id) => {
    const window = windows.find((candidate) => candidate.id === id);
    if (window) toggleMaximize(window);
  };
  useEffect(() => (visible ? registerEnlarger((id) => enlarge.current(id)) : undefined), [visible]);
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
  const pressJunction = (key: string) => (event: ReactPointerEvent<HTMLDivElement>, grab: JunctionGrab) => {
    press(event, windowOf(grab.corner.window), { kind: "resize", handle: grab.corner.handle, zone: "shared", junction: { key, grab } });
    if (gesture.current().kind !== "idle") setJunctionPress({ key, grab, alone: event.altKey });
  };
  const pointOnStage = (event: ReactPointerEvent<HTMLDivElement>): Point | null => {
    const stage = event.currentTarget.closest("[data-canvas-stage]")?.getBoundingClientRect();
    return stage ? { x: event.clientX - stage.left, y: event.clientY - stage.top } : null;
  };
  const zoneUnder = (window: WindowId, handle: ResizeHandle, at: Point): EdgeZone =>
    edgeZoneAt(settledBoxes[window]!, handle, at, edgeHover?.window === window && edgeHover.handle === handle ? edgeHover.zone : null);
  const hoverEdge = (event: ReactPointerEvent<HTMLDivElement>, window: WindowId, handle: ResizeHandle) => {
    if (event.pointerType === "touch" || event.buttons !== 0) return;
    const at = pointOnStage(event);
    if (!at) return;
    const zone = zoneUnder(window, handle, at);
    if (zone === "window" && handle === "e" && yieldToScrollThumb(event.currentTarget, event)) { setEdgeHover(null); return; }
    setEdgeHover({ window, handle, at, zone, alone: event.altKey || zone === "window" });
  };
  const pressEdge = (event: ReactPointerEvent<HTMLDivElement>, window: WindowState, handle: ResizeHandle) => {
    const at = event.pointerType === "touch" ? null : pointOnStage(event);
    const zone = at ? zoneUnder(window.id, handle, at) : "shared";
    press(event, window, { kind: "resize", handle, zone });
    const pressed = pointOnStage(event);
    if (pressed && gesture.current().kind !== "idle") setEdgePress({ window: window.id, handle, at: pressed, alone: event.altKey || zone === "window" });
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
    resize: (handle) => (event) => pressEdge(event, window, handle),
    hoverResize: (handle) => (event) => hoverEdge(event, window.id, handle),
    leaveResize: () => setEdgeHover(null),
  });
  return { shown: draft ?? canvas, preview, dragging, dragCursor, ...light, junctions, grabbedJunction: grabbedJunction?.key ?? null, hoveredJunction: hoveredJunction?.key ?? null, junctionShift: junctionShift(), hoverJunction: setJunctionHover, pressJunction, cancelGesture: () => gesture.cancel(), movingWindow, maximized, toggleMaximize, toggleAlwaysOnTop, bindings };
}
