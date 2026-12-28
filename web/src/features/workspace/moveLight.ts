import { clamp, WINDOW_GAP } from "../../layout/canvas/geometry";
import type { WindowId } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import type { NearbyEdgeLight } from "../ui/edgeLightGeometry";

const REACH = 56;
const GLIDE_MS = 240;
const GLIDE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const STILL = 1;

export function nearbyLight(moved: Rect, other: Rect): NearbyEdgeLight | null {
  const left = Math.max(moved.x, other.x);
  const top = Math.max(moved.y, other.y);
  const sharedX = Math.min(moved.x + moved.w, other.x + other.w) - left;
  const sharedY = Math.min(moved.y + moved.h, other.y + other.h) - top;
  if (sharedX > 0 === sharedY > 0) return null;
  const strength = clamp(1 - (-Math.min(sharedX, sharedY) - WINDOW_GAP) / REACH, 0, 1);
  if (strength === 0) return null;
  return sharedY > 0
    ? { x: moved.x > other.x ? other.w : 0, y: top + sharedY / 2 - other.y, strength }
    : { x: left + sharedX / 2 - other.x, y: moved.y > other.y ? other.h : 0, strength };
}

export type Folded = { window: WindowId; inset: number; w: number; h: number };

const framesOf = (stage: HTMLElement) => [...stage.querySelectorAll<HTMLElement>("[data-canvas-window]")];

export function glideFrames(stage: HTMLElement, folded: Folded): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const before = new Map(framesOf(stage).map((frame) => [frame.dataset.canvasWindow, frame.getBoundingClientRect()]));
  requestAnimationFrame(() => {
    for (const frame of framesOf(stage)) {
      const from = before.get(frame.dataset.canvasWindow);
      const to = frame.getBoundingClientRect();
      if (!from) continue;
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      const timing = { duration: GLIDE_MS, easing: GLIDE_EASING };
      if (Math.hypot(dx, dy) > STILL) frame.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], timing);
      if (frame.dataset.canvasWindow !== folded.window) continue;
      const right = Math.max(0, to.width - folded.inset - folded.w);
      const bottom = Math.max(0, to.height - folded.h);
      frame.querySelector(".window-surface")?.animate([{ clipPath: `inset(0 ${right}px ${bottom}px ${folded.inset}px)` }, { clipPath: "inset(0)" }], timing);
    }
  });
}
