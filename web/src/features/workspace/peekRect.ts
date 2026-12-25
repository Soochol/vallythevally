import { clamp, type Area } from "../../layout/canvas/geometry";
import type { Rect } from "../../layout/placement";

const PEEK_BOTTOM_GAP = 2;

export function peekRect(natural: Rect, anchor: number, area: Area): Rect {
  const w = Math.min(natural.w, area.w);
  const h = Math.min(natural.h, area.h - PEEK_BOTTOM_GAP);
  return { x: clamp(anchor, 0, area.w - w), y: area.h - h - PEEK_BOTTOM_GAP, w, h };
}
