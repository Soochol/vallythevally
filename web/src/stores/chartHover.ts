import type { WindowId } from "../layout/kinds";
import { hasBlockingLayer } from "../features/overlay/topLayer";
import { useLayoutStore } from "./layout";
import { periodTargetCellId, useSelectionStore } from "./selection";

export const HOVER_TRANSIT_MS = 200;

interface PendingHover {
  readonly cellId: WindowId;
  readonly minY: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

let lastY: number | null = null;
let lastUpAt: number | null = null;
let guardedAfterActivate = false;
let pending: PendingHover | null = null;

function cancelPending() {
  if (pending === null) return;
  clearTimeout(pending.timer);
  pending = null;
}

function scheduleHover(cellId: WindowId, minY: number) {
  cancelPending();
  pending = {
    cellId,
    minY,
    timer: setTimeout(() => {
      pending = null;
      guardedAfterActivate = false;
      if (hasBlockingLayer()) return;
      useSelectionStore.getState().setHoveredCell(cellId);
    }, HOVER_TRANSIT_MS),
  };
}

export function hoverChartMove(cellId: WindowId, clientY: number) {
  const now = Date.now();
  const prevY = lastY;
  lastY = clientY;
  if (prevY !== null) {
    if (clientY < prevY) lastUpAt = now;
    else if (clientY > prevY) lastUpAt = null;
  }
  const target = periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState());
  if (cellId === target) {
    cancelPending();
    return;
  }
  const movingUp = prevY !== null && (clientY < prevY || (clientY === prevY && lastUpAt !== null && now - lastUpAt < HOVER_TRANSIT_MS));
  if (!movingUp && !guardedAfterActivate) {
    cancelPending();
    useSelectionStore.getState().setHoveredCell(cellId);
    return;
  }
  if (pending === null || pending.cellId !== cellId) {
    scheduleHover(cellId, clientY);
  } else if (clientY < pending.minY) {
    scheduleHover(cellId, clientY);
  }
}

export function hoverChartLeave(cellId: WindowId) {
  if (pending?.cellId === cellId) cancelPending();
}

export function hoverChartActivate(clientY?: number) {
  cancelPending();
  guardedAfterActivate = true;
  lastUpAt = null;
  if (clientY !== undefined) lastY = clientY;
}

export function hoverTopbarBoundary(clientY: number) {
  cancelPending();
  guardedAfterActivate = false;
  lastUpAt = null;
  lastY = clientY;
}

export function resetChartHover() {
  cancelPending();
  guardedAfterActivate = false;
  lastUpAt = null;
  lastY = null;
}

useSelectionStore.subscribe((state, previous) => {
  if (state.activeCell !== previous.activeCell) {
    cancelPending();
    guardedAfterActivate = true;
    lastUpAt = null;
  } else if (state.hoveredCell === null && previous.hoveredCell !== null) {
    cancelPending();
  }
});
