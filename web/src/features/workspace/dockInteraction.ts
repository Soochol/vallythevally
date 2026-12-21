import { type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { effectiveMinWindowSize, toPx, toRatio, workArea, type Area } from "../../layout/canvas/geometry";
import { moveRect, resizeRect, type Guides, type ResizeHandle } from "../../layout/canvas/snap";
import { carryMove } from "../../layout/dock/carry";
import { canDetach, detachedRect, detachFloatTab, detachWindow, findFloat, floatMinSize, floatOfWindow, floatRects, frontFloat, LAST_DOCKED_NOTICE, moveFloat } from "../../layout/dock/floats";
import type { DockSpace } from "../../layout/dock/geometry";
import { findGroup, groupOfWindow } from "../../layout/dock/tree";
import type { WindowId } from "../../layout/kinds";
import type { DockFloat, DockPlacement, Rect } from "../../layout/placement";
import { useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { touchWindow } from "../../stores/activeWindow";
import { useSelectionStore } from "../../stores/selection";
import { ladderDensity, useUiStore } from "../../stores/ui";
import { blockedMessage, commandAt, evaluateView, type DockCommand, type DockPlan } from "./dockCommands";
import { reducesMotion } from "../../lib/motion";
import { closeWindow } from "./manage";
import { focusWithoutActivation, isProgrammaticFocus } from "./focus";
import { dropAt, evaluateStrip, type StripDrop, type StripGrab } from "./tabStrip";
import { contentX, isCoveredByFloat, readStripView, scrollerForHost, stripUnder, type StripHost } from "./tabStripDom";
import type { FrameBindings } from "./WindowFrame";
import {
  applyArrowGeometry,
  ARROWS,
  type GestureCursor,
  isInteractiveTarget,
  minimumWindowNotice,
  NO_GUIDES,
  type Point,
  RESIZE_CURSOR,
  topologyOf,
  usePointerGesture,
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
type Landing = { kind: "none" } | StripLanding | { kind: "area"; plan: Exclude<DockPlan, { kind: "unchanged" }> };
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

function glideToPlace(window: WindowId, from: number) {
  requestAnimationFrame(() => {
    const tab = document.querySelector<HTMLElement>(`[data-tab-window="${window}"]`);
    if (!tab || reducesMotion()) return;
    const distance = from - tab.getBoundingClientRect().left;
    if (Math.abs(distance) < 1) return;
    tab.animate({ transform: [`translateX(${distance}px)`, "translateX(0)"] }, { duration: TAB_GLIDE_MS, easing: getComputedStyle(tab).getPropertyValue("--ease") });
  });
}

function choose(id: WindowId) {
  touchWindow(id);
  if (useLayoutStore.getState().layout.windows.some((window) => window.id === id && window.kind === "chart")) useSelectionStore.getState().setActiveCell(id);
}

export function useDockInteraction({ root, dock, saved, space, enabled, onPick }: { root: RefObject<HTMLElement | null>; dock: DockPlacement; saved: DockPlacement; space: DockSpace | null; enabled: boolean; onPick(window: WindowId): void }) {
  const current = useRef({ dock, saved, space, enabled, onPick });
  current.current = { dock, saved, space, enabled, onPick };
  const selectTab = (id: WindowId) => {
    current.current.onPick(id);
    useLayoutStore.getState().selectTab(id);
    choose(id);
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

  const evaluate = (start: Start, point: Point, shift: boolean): Outcome => {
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

    if (start.operation.kind === "float-move" || start.operation.kind === "float-resize") {
      const { floatId } = start.operation;
      const float = findFloat(start.dock, floatId);
      const boxes = floatRects(start.dock, room.windows, start.area);
      const others = start.dock.floats.filter((item) => item.id !== floatId).map((item) => boxes[item.id]!);
      const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
      const minSize = float ? floatMinSize(float, room.windows, start.area) : effectiveMinWindowSize(start.window.kind, start.area, ladderDensity());
      const result = start.operation.kind === "float-move"
        ? { ...moveRect(start.operation.rect, offset, others, start.area), atMinimum: false }
        : resizeRect(start.operation.rect, start.operation.handle, offset, minSize, others, start.area);
      const next = moveFloat(frontFloat(start.dock, floatId), floatId, toRatio(result.rect, start.area));
      return { ...idle, draft: next, next: carryMove(start.saved, start.dock, next, start.window.id), guides: result.guides, atMinimum: result.atMinimum };
    }

    if (start.operation.kind === "float-tab") {
      const { floatId, whole } = start.operation;
      if (whole) {
        const boxes = floatRects(start.dock, room.windows, start.area);
        const others = start.dock.floats.filter((item) => item.id !== floatId).map((item) => boxes[item.id]!);
        const offset = { x: point.x - start.point.x, y: point.y - start.point.y };
        const moved = moveRect(start.operation.rect, offset, others, start.area);
        const movedDock = moveFloat(frontFloat(start.dock, floatId), floatId, toRatio(moved.rect, start.area));
        const strip = stripUnder(root.current!, point, floatId);
        if (strip) {
          const view = readStripView(strip.scroller);
          const grab: StripGrab = { window: start.window.id, width: start.tabWidth, pointer: contentX(strip.scroller, point.x), grip: start.grip };
          const drop = evaluateStrip(view, grab);
          const command: DockCommand = strip.host.kind === "group"
            ? { kind: "tab", window: start.window.id, group: strip.host.id, at: drop.at }
            : { kind: "float-tab", window: start.window.id, floatId: strip.host.id, at: drop.at };
          const planned = evaluateView({ saved: start.saved, drawn: start.dock }, command, currentRoom);
          if (planned.plan.kind === "change") {
            return {
              draft: movedDock,
              next: planned.next,
              landing: { kind: "strip", host: strip.host, own: false, window: start.window.id, width: start.tabWidth, label: planned.plan.label, refusal: null, drop },
              guides: NO_GUIDES,
              atMinimum: false,
              grab: { window: start.window.id, point, hint: null },
              leavingFloat: floatId,
            };
          }
        }
        return {
          draft: movedDock,
          next: carryMove(start.saved, start.dock, movedDock, start.window.id),
          landing: NO_LANDING,
          guides: moved.guides,
          atMinimum: false,
          grab: null,
          leavingFloat: null,
        };
      }
      const draft = frontFloat(start.dock, floatId);
      const strip = stripUnder(root.current!, point, null);
      if (strip) {
        const own = strip.host.kind === "float" && strip.host.id === floatId;
        const view = readStripView(strip.scroller);
        const grab: StripGrab = { window: start.window.id, width: start.tabWidth, pointer: contentX(strip.scroller, point.x), grip: start.grip };
        const dropped = evaluateStrip(view, grab);
        const command: DockCommand = strip.host.kind === "group"
          ? { kind: "tab", window: start.window.id, group: strip.host.id, at: dropped.at }
          : { kind: "float-tab", window: start.window.id, floatId: strip.host.id, at: dropped.at };
        const planned = evaluateView({ saved: start.saved, drawn: start.dock }, command, currentRoom);
        const changes = planned.plan.kind === "change";
        const label = own ? "탭 순서 바꾸기" : strip.host.kind === "float" ? "이 창에 탭으로 넣기" : "이 묶음에 탭으로 넣기";
        return {
          draft,
          next: changes ? planned.next : start.saved,
          landing: { kind: "strip", host: strip.host, own, window: start.window.id, width: start.tabWidth, label, refusal: null, drop: dropped },
          guides: NO_GUIDES,
          atMinimum: false,
          grab: own ? null : { window: start.window.id, point, hint: null },
          leavingFloat: null,
        };
      }
      const bounds = root.current!.getBoundingClientRect();
      const rect = detachedRect(start.dock, start.window.id, currentRoom, area, { x: point.x - bounds.left, y: point.y - bounds.top })!;
      const detached = detachFloatTab(start.dock, start.window.id, rect);
      return {
        draft,
        next: carryMove(start.saved, start.dock, detached, start.window.id),
        landing: NO_LANDING,
        guides: NO_GUIDES,
        atMinimum: false,
        grab: { window: start.window.id, point, hint: "따로 띄우기" },
        leavingFloat: null,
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
    const strip = stripUnder(root.current!, point, null);
    if (strip && strip.host.kind === "group") {
      const target = findGroup(start.dock.root, strip.host.id);
      if (target && source) {
        const own = target.id === source.id;
        const view = readStripView(strip.scroller);
        const grab: StripGrab = { window: start.window.id, width: start.tabWidth, pointer: contentX(strip.scroller, point.x), grip: start.grip };
        const dropped = evaluateStrip(view, grab);
        const planned = evaluateView({ saved: start.saved, drawn: start.dock }, { kind: "tab", window: start.window.id, group: target.id, at: dropped.at }, currentRoom);
        const changes = planned.plan.kind === "change";
        const from = source.tabs.indexOf(start.window.id);
        const drop = own && !changes ? dropAt(view, grab, from) : dropped;
        const refusal = own && !changes && dropped.at !== from ? FOLDED_ORDER_REASON : null;
        return { ...idle, next: changes ? planned.next : start.saved, landing: { kind: "strip", host: strip.host, own, window: start.window.id, width: start.tabWidth, label: refusal ?? (own ? "탭 순서 바꾸기" : "이 묶음에 탭으로 넣기"), refusal, drop }, grab: own ? null : idle.grab };
      }
    }
    if (strip && strip.host.kind === "float") {
      const view = readStripView(strip.scroller);
      const grab: StripGrab = { window: start.window.id, width: start.tabWidth, pointer: contentX(strip.scroller, point.x), grip: start.grip };
      const dropped = evaluateStrip(view, grab);
      const planned = evaluateView({ saved: start.saved, drawn: start.dock }, { kind: "float-tab", window: start.window.id, floatId: strip.host.id, at: dropped.at }, currentRoom);
      if (planned.plan.kind === "blocked") {
        return { ...idle, landing: { kind: "area", plan: planned.plan }, grab: { window: start.window.id, point, hint: null } };
      }
      if (planned.plan.kind === "change") {
        return { ...idle, next: planned.next, landing: { kind: "strip", host: strip.host, own: false, window: start.window.id, width: start.tabWidth, label: planned.plan.label, refusal: null, drop: dropped }, grab: { window: start.window.id, point, hint: null } };
      }
      return idle;
    }
    if (isCoveredByFloat(root.current!, point, null)) return idle;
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
    trackShift: true,
    exceedsThreshold: (dx, dy) => Math.hypot(dx, dy) > 5,
    preventUp: (start, wasDragging) => wasDragging || !isTabOperation(start.operation),
    valid,
    onDrag(start, point, shift) {
      setOutcome(evaluate(start, point, shift));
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
    onComplete(start, point, shift, wasDragging, accepted) {
      if (!accepted) return;
      const result = wasDragging ? evaluate(start, point, shift) : null;
      if (result) {
        if (result.landing.kind === "area" && result.landing.plan.kind === "blocked") useSelectionStore.getState().showToast(blockedMessage(result.landing.plan), { tone: "warning" });
        if (result.landing.kind === "strip" && result.landing.refusal) useSelectionStore.getState().showToast(result.landing.refusal, { tone: "warning" });
        if (result.next !== start.saved) useLayoutStore.getState().commitDock({ session: start.session, expected: start.expected, next: result.next });
        if (result.atMinimum) {
          const float = start.operation.kind === "float-resize" ? findFloat(start.dock, start.operation.floatId) : null;
          const minSize = float && current.current.space ? floatMinSize(float, current.current.space.windows, start.area) : undefined;
          minimumWindowNotice(start.window, start.area, minSize);
        }
        if (start.operation.kind !== "dock-tab" || result.next !== start.saved) choose(start.window.id);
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
    if (plan.kind === "change") { state.commitDock({ session: state.session, expected: state.layout.placement.dock, next }); choose(command.window); }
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
      setOutcome(evaluate(active.start, active.point, active.shift));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [scrollDirection, scrollHostKey]);

  useEffect(() => {
    const active = gesture.current();
    if (active.kind !== "idle" && !valid(active.start)) gesture.cancel();
    else if (active.kind === "dragging" && !needsFixedArea(active.start.operation)) setOutcome(evaluate(active.start, active.point, active.shift));
    if (!enabled) setMenu(null);
  }, [dock, session, topology, space?.area.w, space?.area.h, enabled]);

  const press = (event: PointerEvent<HTMLElement>, window: WindowState, operation: Operation) => {
    if (!enabled || event.button !== 0 || !event.isPrimary || gesture.current().kind !== "idle" || !space) return;
    if (operation.kind === "float-move" && isInteractiveTarget(event.target)) return;
    const area = workArea(space.area.w, space.area.h);
    const state = useLayoutStore.getState();
    if (!area || (state.layout.placement.dock !== null && state.layout.placement.dock !== saved)) return;
    const tabOp = isTabOperation(operation);
    const capture = tabOp ? root.current! : event.currentTarget;
    const tab = tabOp ? event.currentTarget.parentElement : null;
    const start: Start = { pointer: event.pointerId, window, operation, point: { x: event.clientX, y: event.clientY }, dock, saved, expected: state.layout.placement.dock, area, session: state.session, topology: topologyOf(state.layout.windows), capture, grip: tab ? event.clientX - tab.getBoundingClientRect().left : 0, tabWidth: tab?.offsetWidth ?? 0 };
    focusWithoutActivation(event.currentTarget);
    gesture.begin(start);
    if (operation.kind !== "dock-tab") {
      choose(window.id);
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
    if (rect && state.commitDock({ session: state.session, expected: state.layout.placement.dock, next: detachWindow(saved, window, rect) })) { choose(window); focusTab(window); }
  };
  const duplicate = (window: WindowId) => {
    const copy = useLayoutStore.getState().duplicateWindow(window);
    if (copy) { choose(copy); focusTab(copy); }
  };
  const lostCapture = (event: PointerEvent<HTMLElement>) => gesture.lostCapture(event.pointerId);
  const floatBindings = (float: DockFloat, window: WindowState): FrameBindings => {
    const area = space && workArea(space.area.w, space.area.h);
    const rect = area && floatRects(saved, space!.windows, area)[float.id];
    return {
      activate: (event) => {
        if (!enabled || gesture.current().kind !== "idle") return;
        const target = event.target;
        if (target instanceof Element) {
          if (target.closest("[data-resize-handle]")) return;
          if (target.closest("[data-tab-window]") && !target.closest(".dock-tab-close, .link-dot")) return;
          if (target.closest("[data-window-header]") && !target.closest("button, .link-dot")) return;
        }
        choose(window.id);
        if (target instanceof Element && target.closest(".window-action, .dock-tab-close")) return;
        useLayoutStore.getState().commitDock({ session, expected: saved, next: frontFloat(saved, float.id) });
      },
      header: {
        onFocus: (event) => {
          if (!enabled || isProgrammaticFocus(event.target) || !(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible") || gesture.current().kind !== "idle") return;
          const state = useLayoutStore.getState();
          const expected = state.layout.placement.dock;
          if (!expected) return;
          choose(window.id);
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
          choose(window.id);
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
    preview: outcome?.landing.kind === "area" ? outcome.landing.plan : null,
    sorting: outcome?.landing.kind === "strip" ? outcome.landing : null,
    landingLabel: outcome?.landing.kind === "area" ? (outcome.landing.plan.kind === "blocked" ? blockedMessage(outcome.landing.plan) : outcome.landing.plan.label) : outcome?.landing.kind === "strip" ? outcome.landing.label : "",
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
    contextTab,
    keyTab,
    selectTab,
    lostCapture,
  };
}

export type DockInteraction = ReturnType<typeof useDockInteraction>;
