import { nearestIndex, xToMinute, flowTimeDomain } from "./timeAxis";
import type { FlowFrame, FlowGeometry, FlowReadout } from "./types";

export function readoutAt(frame: FlowFrame, count: number, index: number | null): FlowReadout | null {
  if (count <= 0) return null;
  const at = index === null ? count - 1 : Math.min(count - 1, Math.max(0, index));
  return {
    index: at,
    minute: frame.minutes[at]!,
    main: frame.main[at] ?? null,
    aux: frame.aux[at] ?? null,
    up: frame.up[at] ?? 0,
    down: frame.down[at] ?? 0,
  };
}

export function indexAtPointer(frame: FlowFrame, count: number, geometry: FlowGeometry, pointerX: number): number | null {
  if (count <= 0) return null;
  const { plot } = geometry;
  if (pointerX < plot.x || pointerX > plot.x + plot.w) return null;
  const minute = xToMinute(pointerX, flowTimeDomain(frame, count), plot.x, plot.w);
  return nearestIndex(frame, count, minute);
}

export function stepIndex(current: number | null, count: number, key: string): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  const from = current ?? last;
  if (key === "ArrowLeft") return Math.max(0, from - 1);
  if (key === "ArrowRight") return Math.min(last, from + 1);
  if (key === "Home") return 0;
  if (key === "End") return last;
  return current;
}
