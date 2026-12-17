import { useEffect, useMemo } from "react";

const ZONE_PX = 24;
const MAX_SPEED_PX = 14;
const MIN_RATIO = 0.15;

export interface EdgeScroll {
  track(box: HTMLElement, point: { readonly x?: number; readonly y?: number }): void;
  release(box: HTMLElement): void;
  stop(): void;
}

function edgeVelocity(at: number, start: number, end: number): number {
  const depth = at < start + ZONE_PX ? at - (start + ZONE_PX) : at > end - ZONE_PX ? at - (end - ZONE_PX) : 0;
  if (depth === 0) return 0;
  const ratio = Math.max(MIN_RATIO, Math.min(1, Math.abs(depth) / ZONE_PX));
  return Math.sign(depth) * Math.ceil(ratio * MAX_SPEED_PX);
}

function createEdgeScroll(): EdgeScroll {
  const moving = new Map<HTMLElement, { readonly x: number; readonly y: number }>();
  let frame: number | null = null;

  const settle = () => {
    if (moving.size > 0 || frame === null) return;
    cancelAnimationFrame(frame);
    frame = null;
  };
  const step = () => {
    for (const [box, speed] of moving) {
      if (speed.y !== 0) box.scrollTop += speed.y;
      if (speed.x !== 0) box.scrollLeft += speed.x;
    }
    frame = moving.size > 0 ? requestAnimationFrame(step) : null;
  };

  return {
    track: (box, point) => {
      const rect = box.getBoundingClientRect();
      const x = point.x === undefined || box.scrollWidth <= box.clientWidth ? 0 : edgeVelocity(point.x, rect.left, rect.right);
      const y = point.y === undefined || box.scrollHeight <= box.clientHeight ? 0 : edgeVelocity(point.y, rect.top, rect.bottom);
      if (x === 0 && y === 0) {
        moving.delete(box);
        settle();
        return;
      }
      moving.set(box, { x, y });
      frame ??= requestAnimationFrame(step);
    },
    release: (box) => {
      moving.delete(box);
      settle();
    },
    stop: () => {
      moving.clear();
      settle();
    },
  };
}

export function useEdgeScroll(): EdgeScroll {
  const edge = useMemo(createEdgeScroll, []);
  useEffect(() => edge.stop, [edge]);
  return edge;
}
