import { type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toPx, toRatio, workArea, type Area, type Size } from "../../layout/canvas/geometry";
import { moveRect, resizeRect, type Guides, type ResizeHandle } from "../../layout/canvas/snap";
import { carryMove } from "../../layout/dock/carry";
import { canDetach, detachedRect, detachFloatTab, detachWindow, findFloat, floatMinSize, floatOfWindow, floatRects, frontFloat, LAST_DOCKED_NOTICE, moveFloat } from "../../layout/dock/floats";
import type { DockSpace } from "../../layout/dock/geometry";
import { groupOfWindow } from "../../layout/dock/tree";
import type { WindowId, WindowRef } from "../../layout/kinds";
import type { DockFloat, DockPlacement, Rect } from "../../layout/placement";
import { tuckRefusal } from "../../layout/tucked";
import { useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { touchWindow } from "../../stores/activeWindow";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { blockedMessage, commandAt, evaluateView, REORDER_TAB_LABEL, type DockCommand, type DockPlan } from "./dockCommands";
import { reducesMotion } from "../../lib/motion";
import { closeWindow, tuckWindow } from "./manage";
import { TUCK_LABEL, TUCK_LAST_DOCKED, TUCK_LAST_VISIBLE, TUCK_ZONE, tuckBand } from "./canvasDrag";
import { focusWithoutActivation, isProgrammaticFocus } from "./focus";
import { dropAt, evaluateStrip, type StripDrop, type StripGrab } from "./tabStrip";
import { contentX, dockHitAt, readStripView, scrollerForHost, type DockHit, type StripHost } from "./tabStripDom";
import type { FrameBindings } from "./WindowFrame";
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

export type TabMenu = { window: WindowId; x: number; y: number };
type Operation =
  | { kind: "dock-tab" }
  | { kind: "float-tab"; floatId: string; whole: boolean; rect: Rect }
  | { kind: "float-move"; floatId: string; rect: Rect }
  | { kind: "float-resize"; floatId: string; rect: Rect; handle: ResizeHandle };
type ActiveDrag = { window: WindowId; operation: Operation };
type Start = { pointer: number; window: WindowState; operation: Operation; point: Point; area: Area; dock: DockPlacement; saved: DockPlacement; expected: DockPlacement | null; session: number; topology: string; capture: HTMLElement; grip: number; tabWidth: number };
export type TabGrab = { window: WindowId; point: Point; hint: string | null };
export type StripLanding = { kind: "strip"; host: StripHost; own: boolean; window: WindowId; width: number; label: string; refusal: string | null; drop: StripDrop };
type TuckLanding = { kind: "tuck"; window: WindowId; plan: Exclude<DockPlan, { kind: "unchanged" }> };
type Landing = { kind: "none" } | StripLanding | { kind: "area"; plan: Exclude<DockPlan, { kind: "unchanged" }> } | TuckLanding;
type Outcome = { draft: DockPlacement; next: DockPlacement; landing: Landing; guides: Guides; atMinimum: boolean; grab: TabGrab | null; leavingFloat: string | null };
const NO_LANDING: Landing = { kind: "none" };
const STRIP_SCROLL_SPEED = 600;
const TAB_GLIDE_MS = 120;
const FOLDED_ORDER_REASON = "자리가 좁아 접혀 들어온 탭과는 순서를 바꿀 수 없습니다";
export const floatPanelId = (id: string) => `float-panel-${id}`;
export const focusTab = (id: WindowId) => requestAnimationFrame(() => focusWithoutActivation(document.getElementById(`window-tab-${id}`) ?? document.querySelector<HTMLElement>(`[data-window-header="${id}"]`)));

const needsFixedArea = (operation: Operation) =>
  operation.kind === "float-move" || operation.kind === "float-resize" || (operation.kind === "float-tab" && operation.whole);

const isTabOperation = (operation: Operation) => operation.kind === "dock-tab" || operation.kind === "float-tab";

const carriedFloat = (operation: Operation) => (operation.kind === "float-move" || (operation.kind === "float-tab" && operation.whole) ? operation : null);

function tuckLanding(start: Start, area: Size): TuckLanding {
  const { layout } = useLayoutStore.getState();
  const refusal = tuckRefusal({ ...layout.placement, dock: start.saved }, layout.windows, start.window.id, "dock");
  const rect = tuckBand(area);
  const plan: TuckLanding["plan"] = refusal
    ? { kind: "blocked", rect, label: refusal === "last-visible" ? TUCK_LAST_VISIBLE : TUCK_LAST_DOCKED }
    : { kind: "change", dock: start.dock, rect, label: TUCK_LABEL };
  return { kind: "tuck", window: start.window.id, plan };
}

const landingText = (plan: Exclude<DockPlan, { kind: "unchanged" }> | null): string => (plan === null ? "" : plan.kind === "blocked" ? blockedMessage(plan) : plan.label);

const landingPlan = (landing: Landing | undefined) => (landing?.kind === "area" || landing?.kind === "tuck" ? landing.plan : null);

function moveFloatDraft(dock: DockPlacement, floatId: string, rect: Rect, offset: Point, windows: readonly WindowRef[], area: Area) {
  const boxes = floatRects(dock, windows, area);
  const others = dock.floats.filter((item) => item.id !== floatId).map((item) => boxes[item.id]!);
  const moved = moveRect(rect, offset, others, area);
  return { dock: moveFloat(frontFloat(dock, floatId), floatId, toRatio(moved.rect, area)), guides: moved.guides };
}

function evaluateStripLanding(
  start: Start,
  hit: Extract<DockHit, { kind: "strip" }>,
  point: Point,
  room: DockSpace,
  options: { draft: DockPlacement; ownTabs: readonly WindowId[] | null; leavingFloat: string | null },
): Outcome | null {
  const view = readStripView(hit.scroller);
  const grab: StripGrab = { window: start.window.id, width: start.tabWidth, pointer: contentX(hit.scroller, point.x), grip: start.grip };
  const dropped = evaluateStrip(view, grab);
  const command: DockCommand = hit.host.kind === "group"
    ? { kind: "tab", window: start.window.id, group: hit.host.id, at: dropped.at }
    : { kind: "float-tab", window: start.window.id, floatId: hit.host.id, at: dropped.at };
  const planned = evaluateView({ saved: start.saved, drawn: start.dock }, command, room);
  const base: Outcome = {
    draft: options.draft,
    next: start.saved,
    landing: NO_LANDING,
    guides: NO_GUIDES,
    atMinimum: false,
    grab: { window: start.window.id, point, hint: null },
    leavingFloat: null,
  };
  if (options.ownTabs !== null) {
    const changes = planned.plan.kind === "change";
    const from = options.ownTabs.indexOf(start.window.id);
    const drop = !changes ? dropAt(view, grab, from) : dropped;
    const refusal = !changes && dropped.at !== from ? FOLDED_ORDER_REASON : null;
    const label = refusal ?? (planned.plan.kind === "change" ? planned.plan.label : REORDER_TAB_LABEL);
    return {
      ...base,
      next: changes ? planned.next : start.saved,
      landing: { kind: "strip", host: hit.host, own: true, window: start.window.id, width: start.tabWidth, label, refusal, drop },
      grab: null,
    };
  }
  if (planned.plan.kind === "blocked") {
    return { ...base, landing: { kind: "area", plan: planned.plan } };
  }
  if (planned.plan.kind !== "change") return null;
  return {
    ...base,
    next: planned.next,
    landing: { kind: "strip", host: hit.host, own: false, window: start.window.id, width: start.tabWidth, label: planned.plan.label, refusal: null, drop: dropped },
    leavingFloat: options.leavingFloat,
  };
}

function glideToPlace(window: WindowId, from: number) {
  requestAnimationFrame(() => {
    const tab = document.querySelector<HTMLElement>(`[data-tab-window="${window}"]`);
    if (!tab || reducesMotion()) return;
    const distance = from - tab.getBoundingClientRect().left;
    if (Math.abs(distance) < 1) return;
    tab.animate({ transform: [`translateX(${distance}px)`, "translateX(0)"] }, { duration: TAB_GLIDE_MS, easing: getComputedStyle(tab).getPropertyValue("--ease") });
  });
}

export function chooseDockWindow(id: WindowId) {
  touchWindow(id);
  if (useLayoutStore.getState().layout.windows.some((window) => window.id === id && window.kind === "chart")) useSelectionStore.getState().setActiveCell(id);
}

export function useDockInteraction({ root, dock, saved, space, enabled, onPick }: { root: RefObject<HTMLElement | null>; dock: DockPlacement; saved: DockPlacement; space: DockSpace | null; enabled: boolean; onPick(window: WindowId): void }) {
  const current = useRef({ dock, saved, space, enabled, onPick });
  current.current = { dock, saved, space, enabled, onPick };
  const selectTab = (id: WindowId) => {
    current.current.onPick(id);
    useLayoutStore.getState().selectTab(id);
    chooseDockWindow(id);
  };
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [menu, setMenu] = useState<TabMenu | null>(null);
  const dragging = activeDrag !== null;
  const scrollHost = outcome?.landing.kind === "strip" ? outcome.landing.host : null;
  const scrollHostKey = scrollHost ? `${scrollHost.kind}:${scrollHost.id}` : null;
  const scrollDirection = outcome?.landing.kind === "strip" ? outcome.landing.drop.scroll : 0;
  const dragCursor: GestureCursor | null = activeDrag
    ? activeDrag.operation.kind === "float-resize"
      ? RESIZE_CURSOR[activeDrag.operation.handle]
      : "grabbing"
    : null;
  const activeResize = activeDrag?.operation.kind === "float-resize" ? { floatId: activeDrag.operation.floatId, handle: activeDrag.operation.handle } : null;
  const movingFloat = activeDrag && (activeDrag.operation.kind === "float-move" || (activeDrag.operation.kind === "float-tab" && activeDrag.operation.whole)) ? activeDrag.operation.floatId : null;
  const session = useLayoutStore((s) => s.session);
  const windows = useLayoutStore((s) => s.layout.windows);
  const topology = topologyOf(windows);

  useLayoutEffect(() => {
    const rootElement = document.documentElement;
    if (dragCursor) rootElement.dataset.dockCursor = dragCursor;
    else delete rootElement.dataset.dockCursor;
    return () => {
      delete rootElement.dataset.dockCursor;
    };
  }, [dragCursor]);

  const valid = (start: Start) => {
    const state = useLayoutStore.getState();
    const latest = current.current;
    return latest.enabled && useUiStore.getState().prefs.placementMode === "dock" && state.session === start.session && state.layout.placement.dock === start.expected && latest.space !== null && root.current !== null && root.current.clientWidth > 0 && root.current.clientHeight > 0 && topologyOf(state.layout.windows) === start.topology && (!needsFixedArea(start.operation) || (latest.space?.area.w === start.area.w && latest.space.area.h === start.area.h && root.current?.clientWidth === start.area.w && root.current.clientHeight === start.area.h));
  };

  const evaluate = (start: Start, point: Point, { shift }: GestureModifiers): Outcome => {
    const room = current.current.space!;
    const area = needsFixedArea(start.operation) ? start.area : workArea(root.current!.clientWidth, root.current!.clientHeight)!;
    const currentRoom = needsFixedArea(start.operation) ? room : { ...room, area };
    const idle: Outcome = {
      draft: start.dock,
      next: start.saved,
      landing: NO_LANDING,
      guides: NO_GUIDES,
      atMinimum: false,
      grab: start.operation.kind === "dock-tab" ? { window: start.window.id, point, hint: null } : null,
      leavingFloat: null,
    };

    if (start.operation.kind !== "float-resize") {
      const bounds = root.current!.getBoundingClientRect();
      if (point.y - bounds.top > bounds.height - TUCK_ZONE) {
        const carried = carriedFloat(start.operation);
        const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
        const draft = carried ? moveFloatDraft(start.dock, carried.floatId, carried.rect, offset, room.windows, start.area).dock : start.dock;
        return { ...idle, draft, landing: tuckLanding(start, area) };
      }
    }

    if (start.operation.kind === "float-move") {
      const { floatId, rect } = start.operation;
      const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
      const moved = moveFloatDraft(start.dock, floatId, rect, offset, room.windows, start.area);
      return { ...idle, draft: moved.dock, next: carryMove(start.saved, start.dock, moved.dock, start.window.id), guides: moved.guides };
    }

    if (start.operation.kind === "float-resize") {
      const { floatId, rect, handle } = start.operation;
      const float = findFloat(start.dock, floatId);
      const boxes = floatRects(start.dock, room.windows, start.area);
      const others = start.dock.floats.filter((item) => item.id !== floatId).map((item) => boxes[item.id]!);
      const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
      const minSize = float
        ? floatMinSize(float, room.windows, start.area)
        : minSizeFor(start.window, room.windows, start.area);
      const result = resizeRect(rect, handle, offset, minSize, others, start.area);
      const next = moveFloat(frontFloat(start.dock, floatId), floatId, toRatio(result.rect, start.area));
      return { ...idle, draft: next, next: carryMove(start.saved, start.dock, next, start.window.id), guides: result.guides, atMinimum: result.atMinimum };
    }

    if (start.operation.kind === "float-tab") {
      const { floatId, whole } = start.operation;
      if (whole) {
        const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
        const moved = moveFloatDraft(start.dock, floatId, start.operation.rect, offset, room.windows, start.area);
        const hit = dockHitAt(root.current!, point, floatId);
        if (hit?.kind === "strip") {
          const landed = evaluateStripLanding(start, hit, point, currentRoom, { draft: moved.dock, ownTabs: null, leavingFloat: floatId });
          if (landed) return landed;
        }
        return { ...idle, draft: moved.dock, next: carryMove(start.saved, start.dock, moved.dock, start.window.id), guides: moved.guides };
      }
      const draft = frontFloat(start.dock, floatId);
      const hit = dockHitAt(root.current!, point, null);
      if (hit?.kind === "strip") {
        const ownFloat = hit.host.kind === "float" && hit.host.id === floatId ? findFloat(start.dock, floatId) : null;
        return evaluateStripLanding(start, hit, point, currentRoom, { draft, ownTabs: ownFloat?.tabs ?? null, leavingFloat: null })
          ?? { ...idle, draft, grab: { window: start.window.id, point, hint: null } };
      }
      const bounds = root.current!.getBoundingClientRect();
      const rect = detachedRect(start.dock, start.window.id, currentRoom, area, { x: point.x - bounds.left, y: point.y - bounds.top })!;
      const detached = detachFloatTab(start.dock, start.window.id, rect);
      return {
        ...idle,
        draft,
        next: carryMove(start.saved, start.dock, detached, start.window.id),
        grab: { window: start.window.id, point, hint: "따로 띄우기" },
      };
    }

    if (shift) {
      const bounds = root.current!.getBoundingClientRect();
      const rect = detachedRect(start.dock, start.window.id, currentRoom, area, { x: point.x - bounds.left, y: point.y - bounds.top })!;
      const next = detachWindow(start.dock, start.window.id, rect);
      return next === start.dock
        ? { ...idle, landing: { kind: "area", plan: { kind: "blocked", rect: toPx(rect, area), label: LAST_DOCKED_NOTICE } } }
        : { ...idle, next: carryMove(start.saved, start.dock, next, start.window.id), landing: { kind: "area", plan: { kind: "change", dock: next, rect: toPx(rect, area), label: "띄우기" } } };
    }
    const source = groupOfWindow(start.dock.root, start.window.id);
    const hit = dockHitAt(root.current!, point, null);
    if (hit?.kind === "strip") {
      const ownTabs = hit.host.kind === "group" && source?.id === hit.host.id ? source.tabs : null;
      return evaluateStripLanding(start, hit, point, currentRoom, { draft: start.dock, ownTabs, leavingFloat: null }) ?? idle;
    }
    if (hit?.kind === "float-cover") return idle;
    const command = commandAt(root.current!, start.dock, start.window.id, point, currentRoom);
    const planned = command ? evaluateView({ saved: start.saved, drawn: start.dock }, command, currentRoom) : null;
    const landing: Landing = planned && planned.plan.kind !== "unchanged" ? { kind: "area", plan: planned.plan } : NO_LANDING;
    return { ...idle, landing, next: planned?.plan.kind === "change" ? planned.next : idle.next, grab: { window: start.window.id, point, hint: canDetach(start.dock, start.window.id) ? "Shift 띄우기" : null } };
  };

  const gesture = usePointerGesture<Start>({
    className: "dock-dragging",
    classOnPress: false,
    shieldWhilePressed: false,
    suppressOnCancel: false,
    exceedsThreshold: (dx, dy) => Math.hypot(dx, dy) > 5,
    preventUp: (start, wasDragging) => wasDragging || !isTabOperation(start.operation),
    valid,
    onDrag(start, point, modifiers) {
      setOutcome(evaluate(start, point, modifiers));
      setActiveDrag((now) => (now?.window === start.window.id && now.operation === start.operation ? now : { window: start.window.id, operation: start.operation }));
      setMenu(null);
    },
    onFinish(start, reason) {
      const lifted = document.querySelector<HTMLElement>("[data-lifted]");
      if (lifted) glideToPlace(start.window.id, lifted.getBoundingClientRect().left);
      setOutcome(null);
      setActiveDrag(null);
      if (reason === "cancel") focusTab(start.window.id);
    },
    onComplete(start, point, modifiers, wasDragging, accepted) {
      if (!accepted) return;
      const result = wasDragging ? evaluate(start, point, modifiers) : null;
      if (result?.landing.kind === "tuck") {
        tuckWindow(result.landing.window);
      } else if (result) {
        if (result.landing.kind === "area" && result.landing.plan.kind === "blocked") useSelectionStore.getState().showToast(blockedMessage(result.landing.plan), { tone: "warning" });
        if (result.landing.kind === "strip" && result.landing.refusal) useSelectionStore.getState().showToast(result.landing.refusal, { tone: "warning" });
        if (result.next !== start.saved) useLayoutStore.getState().commitDock({ session: start.session, expected: start.expected, next: result.next });
        if (result.atMinimum) {
          const float = start.operation.kind === "float-resize" ? findFloat(start.dock, start.operation.floatId) : null;
          const minSize = float && current.current.space ? floatMinSize(float, current.current.space.windows, start.area) : undefined;
          minimumWindowNotice(start.window, start.area, minSize);
        }
        if (!isTabOperation(start.operation) || result.next !== start.saved) chooseDockWindow(start.window.id);
        focusTab(start.window.id);
      } else if (isTabOperation(start.operation)) {
        selectTab(start.window.id);
      } else {
        useLayoutStore.getState().commitDock({ session: start.session, expected: start.expected, next: frontFloat(start.saved, start.operation.floatId) });
      }
    },
  });

  const execute = (command: DockCommand) => {
    const latest = current.current;
    const state = useLayoutStore.getState();
    if (!latest.enabled || !latest.space || (state.layout.placement.dock !== null && state.layout.placement.dock !== latest.saved)) return;
    const { plan, next } = evaluateView({ saved: latest.saved, drawn: latest.dock }, command, latest.space);
    if (plan.kind === "blocked") useSelectionStore.getState().showToast(blockedMessage(plan), { tone: "warning" });
    if (plan.kind === "change") { state.commitDock({ session: state.session, expected: state.layout.placement.dock, next }); chooseDockWindow(command.window); }
    else if (plan.kind === "unchanged" && (command.kind === "tab" || command.kind === "float-tab")) selectTab(command.window);
    focusTab(command.window);
  };

  useEffect(() => {
    if (scrollDirection === 0 || scrollHost === null || !root.current) return;
    const scroller = scrollerForHost(root.current, scrollHost);
    if (!scroller) return;
    let frame = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      const active = gesture.current();
      if (active.kind !== "dragging") return;
      scroller.scrollLeft += scrollDirection * STRIP_SCROLL_SPEED * ((now - (last ?? now)) / 1000);
      last = now;
      setOutcome(evaluate(active.start, active.point, active.modifiers));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [scrollDirection, scrollHostKey]);

  useEffect(() => {
    const active = gesture.current();
    if (active.kind !== "idle" && !valid(active.start)) gesture.cancel();
    else if (active.kind === "dragging" && !needsFixedArea(active.start.operation)) setOutcome(evaluate(active.start, active.point, active.modifiers));
    if (!enabled) setMenu(null);
  }, [dock, session, topology, space?.area.w, space?.area.h, enabled]);

  const press = (event: GesturePress, window: WindowState, operation: Operation) => {
    if (!enabled || event.button !== 0 || !event.isPrimary || gesture.current().kind !== "idle" || !space) return;
    const grabButton = operation.kind === "float-move" || operation.kind === "dock-tab" ? windowGrabButton(event.target) : null;
    if (operation.kind === "float-move" && grabButton === null && isInteractiveTarget(event.target)) return;
    const pressed = event.currentTarget as HTMLElement;
    const area = workArea(space.area.w, space.area.h);
    const state = useLayoutStore.getState();
    if (!area || (state.layout.placement.dock !== null && state.layout.placement.dock !== saved)) return;
    const tabOp = isTabOperation(operation);
    const capture = grabButton ?? (tabOp ? root.current! : pressed);
    const tab = tabOp ? (grabButton ? document.getElementById(`window-tab-${window.id}`) : pressed)?.parentElement ?? null : null;
    const grip = tab ? (grabButton ? tab.offsetWidth / 2 : event.clientX - tab.getBoundingClientRect().left) : 0;
    const start: Start = { pointer: event.pointerId, window, operation, point: { x: event.clientX, y: event.clientY }, dock, saved, expected: state.layout.placement.dock, area, session: state.session, topology: topologyOf(state.layout.windows), capture, grip, tabWidth: tab?.offsetWidth ?? 0 };
    focusWithoutActivation(grabButton ?? pressed);
    gesture.begin(start);
    if (!tabOp) {
      chooseDockWindow(window.id);
      setOutcome({ draft: frontFloat(dock, operation.floatId), next: saved, landing: NO_LANDING, guides: NO_GUIDES, atMinimum: false, grab: null, leavingFloat: null });
    } else if (operation.kind === "float-tab" && operation.whole) {
      setOutcome({ draft: frontFloat(dock, operation.floatId), next: saved, landing: NO_LANDING, guides: NO_GUIDES, atMinimum: false, grab: null, leavingFloat: null });
    }
  };
  const openMenu = (window: WindowId, x: number, y: number) => {
    focusWithoutActivation(document.getElementById(`window-tab-${window}`));
    setMenu({ window, x, y });
  };
  const contextTab = (event: MouseEvent<HTMLButtonElement>, window: WindowId) => {
    if (!groupOfWindow(dock.root, window)) return;
    event.preventDefault();
    openMenu(window, event.clientX, event.clientY);
  };
  const keyTab = (event: KeyboardEvent<HTMLButtonElement>, window: WindowId): boolean => {
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      if (!groupOfWindow(dock.root, window)) return false;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      openMenu(window, box.left, box.bottom);
      return true;
    }
    if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const step = event.key === "ArrowLeft" ? -1 : 1;
      const group = groupOfWindow(dock.root, window);
      if (group) {
        if (group.tabs.length <= 1) return false;
        event.preventDefault();
        execute({ kind: "tab", window, group: group.id, at: Math.max(0, Math.min(group.tabs.length - 1, group.tabs.indexOf(window) + step)) });
        return true;
      }
      const float = floatOfWindow(dock, window);
      if (float) {
        if (float.tabs.length <= 1) return false;
        event.preventDefault();
        execute({ kind: "float-tab", window, floatId: float.id, at: Math.max(0, Math.min(float.tabs.length - 1, float.tabs.indexOf(window) + step)) });
        return true;
      }
    }
    return false;
  };
  const detach = (window: WindowId) => {
    const state = useLayoutStore.getState();
    const area = space && workArea(space.area.w, space.area.h);
    if (!enabled || !space || !area || (state.layout.placement.dock !== null && state.layout.placement.dock !== saved)) return;
    const rect = detachedRect(dock, window, space, area);
    if (!rect) return;
    const detached = detachWindow(dock, window, rect);
    if (detached !== dock && state.commitDock({ session: state.session, expected: state.layout.placement.dock, next: carryMove(saved, dock, detached, window) })) { chooseDockWindow(window); focusTab(window); }
  };
  const duplicate = (window: WindowId) => {
    const copy = useLayoutStore.getState().duplicateWindow(window);
    if (copy) { chooseDockWindow(copy); focusTab(copy); }
  };
  const lostCapture = (event: PointerEvent<HTMLElement>) => gesture.lostCapture(event.pointerId);
  const floatBindings = (float: DockFloat, window: WindowState): FrameBindings => {
    const area = space && workArea(space.area.w, space.area.h);
    const rect = area && floatRects(saved, space!.windows, area)[float.id];
    return {
      activate: (event) => {
        if (!enabled || gesture.current().kind !== "idle") return;
        const target = event.target;
        if (rect && windowGrabButton(target)) { press(event, window, { kind: "float-move", floatId: float.id, rect }); return; }
        if (target instanceof Element) {
          if (target.closest("[data-resize-handle]")) return;
          if (target.closest("[data-tab-window]") && !target.closest(".dock-tab-close, .link-dot")) return;
          if (target.closest("[data-window-header]") && !target.closest("button, .link-dot")) return;
        }
        chooseDockWindow(window.id);
        if (target instanceof Element && target.closest(".window-action, .dock-tab-close")) return;
        useLayoutStore.getState().commitDock({ session, expected: saved, next: frontFloat(saved, float.id) });
      },
      header: {
        onFocus: (event) => {
          if (!enabled || isProgrammaticFocus(event.target) || !(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible") || gesture.current().kind !== "idle") return;
          const state = useLayoutStore.getState();
          const expected = state.layout.placement.dock;
          if (!expected) return;
          chooseDockWindow(window.id);
          state.commitDock({ session: state.session, expected, next: frontFloat(expected, float.id) });
        },
        onPointerDown: (event) => {
          if (!rect) return;
          if (event.target instanceof Element && event.target.closest("[data-tab-window], .link-dot")) return;
          press(event, window, { kind: "float-move", floatId: float.id, rect });
        },
        onLostPointerCapture: lostCapture,
        onKeyDown: (event) => {
          if (!enabled || event.target !== event.currentTarget || !area || !rect) return;
          if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); closeWindow(window.id, windowName(useLayoutStore.getState().layout.windows, window)); return; }
          const offset = ARROWS[event.key];
          if (!offset || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          const boxes = floatRects(saved, space!.windows, area);
          const others = saved.floats.filter((item) => item.id !== float.id).map((item) => boxes[item.id]!);
          const minSize = floatMinSize(float, space!.windows, area);
          const result = applyArrowGeometry(rect, window, others, area, offset, event.shiftKey, minSize);
          useLayoutStore.getState().commitDock({ session, expected: saved, next: moveFloat(frontFloat(saved, float.id), float.id, toRatio(result.rect, area)) });
          chooseDockWindow(window.id);
          if (result.atMinimum) minimumWindowNotice(window, area, minSize);
        },
      },
      resize: (handle) => (event) => { if (rect) press(event, window, { kind: "float-resize", floatId: float.id, rect, handle }); },
    };
  };
  return {
    grab: outcome?.grab ?? null,
    grabbed: outcome?.grab?.window ?? null,
    leavingFloat: outcome?.leavingFloat ?? null,
    shown: outcome?.draft ?? dock,
    guides: outcome?.guides ?? NO_GUIDES,
    dragging,
    dragCursor,
    activeResize,
    movingFloat,
    preview: landingPlan(outcome?.landing),
    sorting: outcome?.landing.kind === "strip" ? outcome.landing : null,
    landingLabel: outcome?.landing.kind === "strip" ? outcome.landing.label : landingText(landingPlan(outcome?.landing)),
    menu,
    setMenu,
    detach,
    duplicate,
    canDetach: (window: WindowId) => canDetach(dock, window),
    floatBindings,
    pressTab: (event: PointerEvent<HTMLButtonElement>, id: WindowId) => {
      const window = windows.find((candidate) => candidate.id === id);
      if (!window) return;
      const float = floatOfWindow(dock, id);
      if (float) {
        const area = space && workArea(space.area.w, space.area.h);
        const rect = area && floatRects(dock, space.windows, area)[float.id];
        if (!rect) return;
        press(event, window, { kind: "float-tab", floatId: float.id, whole: float.tabs.length === 1, rect });
        return;
      }
      press(event, window, { kind: "dock-tab" });
    },
    pressGroupHead: (event: globalThis.PointerEvent, id: WindowId) => {
      const window = windows.find((candidate) => candidate.id === id);
      if (window && windowGrabButton(event.target)) press(event, window, { kind: "dock-tab" });
    },
    contextTab,
    keyTab,
    selectTab,
    lostCapture,
  };
}

export type DockInteraction = ReturnType<typeof useDockInteraction>;
