import { OVERLAY_GAP, placeOverlay, type Placement, type Rect } from "../../ui/position";

export type TipPlacement = Placement | "pointer";

export interface Size {
  readonly width: number;
  readonly height: number;
}

interface TipSpot {
  readonly left: number;
  readonly top: number;
  readonly originX: number;
  readonly originY: number;
}

const POINTER_OFFSET = 14;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

export const pointRect = (x: number, y: number): Rect => ({ left: x, right: x, top: y, bottom: y });

export const circleRect = (x: number, y: number, r: number): Rect => ({ left: x - r, right: x + r, top: y - r, bottom: y + r });

function besidePointer({ left: x, top: y }: Rect, box: Size, viewport: Size) {
  const fitsRight = x + POINTER_OFFSET + box.width <= viewport.width - OVERLAY_GAP;
  const fitsBelow = y + POINTER_OFFSET + box.height <= viewport.height - OVERLAY_GAP;
  return {
    left: Math.max(OVERLAY_GAP, fitsRight ? x + POINTER_OFFSET : x - box.width - POINTER_OFFSET),
    top: Math.max(OVERLAY_GAP, fitsBelow ? y + POINTER_OFFSET : y - box.height - POINTER_OFFSET),
  };
}

export function placeTip(anchor: Rect, box: Size, viewport: Size, placement: TipPlacement, within?: Rect): TipSpot {
  const spot = placement === "pointer" ? besidePointer(anchor, box, viewport) : placeOverlay(anchor, box, viewport, placement);
  const left = within ? clamp(spot.left, within.left, Math.max(within.left, within.right - box.width)) : spot.left;
  return {
    left,
    top: spot.top,
    originX: clamp((anchor.left + anchor.right) / 2 - left, 0, box.width),
    originY: clamp((anchor.top + anchor.bottom) / 2 - spot.top, 0, box.height),
  };
}
