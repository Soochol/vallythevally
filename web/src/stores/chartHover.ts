import type { WindowId } from "../layout/kinds";
import { hasBlockingLayer } from "../features/overlay/topLayer";
import { useLayoutStore } from "./layout";
import { periodTargetCellId, useSelectionStore } from "./selection";

export const HOVER_TRANSIT_MS = 350;
export const POST_CLICK_GUARD_MS = 1200;
const DOWNWARD_JITTER_PX = 4;

interface UpwardMotion {
  readonly at: number;
  readonly peakY: number;
  readonly seq: number;
}

interface PendingHover {
  readonly cellId: WindowId;
  readonly minY: number;
  readonly upwardSeq: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ActivateGuard {
  readonly cellId: WindowId;
  readonly until: number;
  readonly y: number;
}

let lastY: number | null = null;
let upwardSeq = 0;
let upward: UpwardMotion | null = null;
let guard: ActivateGuard | null = null;
let pending: PendingHover | null = null;

function cancelPending() {
  if (pending === null) return;
  clearTimeout(pending.timer);
  pending = null;
}

function trackPointerY(clientY: number, now: number) {
  const prevY = lastY;
  lastY = clientY;
  if (guard !== null && (now >= guard.until || clientY > guard.y + DOWNWARD_JITTER_PX)) {
    guard = null;
  }
  if (prevY === null) return;
  if (clientY < prevY) {
    upwardSeq += 1;
    upward = {
      at: now,
      peakY: upward === null ? clientY : Math.min(upward.peakY, clientY),
      seq: upwardSeq,
    };
  } else if (clientY > prevY && (upward === null || clientY > upward.peakY + DOWNWARD_JITTER_PX)) {
    upward = null;
  }
}

function isMovingUp(clientY: number, now: number): boolean {
  return upward !== null
    && now - upward.at < HOVER_TRANSIT_MS
    && clientY <= upward.peakY + DOWNWARD_JITTER_PX;
}

function scheduleHover(cellId: WindowId, minY: number) {
  cancelPending();
  pending = {
    cellId,
    minY,
    upwardSeq: upward?.seq ?? 0,
    timer: setTimeout(() => {
      pending = null;
      guard = null;
      if (hasBlockingLayer()) return;
      useSelectionStore.getState().setHoveredCell(cellId);
    }, HOVER_TRANSIT_MS),
  };
}

export function trackGlobalPointer(clientY: number) {
  trackPointerY(clientY, Date.now());
}

export function installChartHoverTracker(): () => void {
  const onPointer = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    trackGlobalPointer(event.clientY);
  };
  window.addEventListener("pointermove", onPointer, { capture: true, passive: true });
  window.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
  return () => {
    window.removeEventListener("pointermove", onPointer, true);
    window.removeEventListener("pointerdown", onPointer, true);
  };
}

export function hoverChartMove(cellId: WindowId, clientY: number) {
  const now = Date.now();
  trackPointerY(clientY, now);
  const target = periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState());
  if (cellId === target) {
    cancelPending();
    return;
  }
  const movingUp = isMovingUp(clientY, now);
  const guarded = guard !== null && now < guard.until;
  if (!movingUp && !guarded) {
    cancelPending();
    useSelectionStore.getState().setHoveredCell(cellId);
    return;
  }
  if (pending === null || pending.cellId !== cellId) {
    scheduleHover(cellId, clientY);
  } else if (clientY < pending.minY || (upward !== null && upward.seq > pending.upwardSeq)) {
    scheduleHover(cellId, Math.min(pending.minY, clientY));
  }
}

export function hoverChartLeave(cellId: WindowId) {
  if (pending?.cellId === cellId) cancelPending();
}

export function cancelChartHover() {
  cancelPending();
  guard = null;
  upward = null;
}

export function hoverChartActivate(cellId: WindowId, clientY: number) {
  cancelChartHover();
  lastY = clientY;
  guard = { cellId, until: Date.now() + POST_CLICK_GUARD_MS, y: clientY };
}

export function hoverTopbarEnter(clientY: number) {
  cancelChartHover();
  lastY = clientY;
}

export function resetChartHover() {
  cancelChartHover();
  lastY = null;
}

useSelectionStore.subscribe((state, previous) => {
  if (state.activeCell !== previous.activeCell) {
    cancelPending();
    upward = null;
    if (guard !== null && guard.cellId !== state.activeCell) guard = null;
  } else if (state.hoveredCell === null && previous.hoveredCell !== null) {
    cancelPending();
  }
});
