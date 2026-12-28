export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface TipSpot {
  readonly left: number;
  readonly top: number;
  readonly from: "above" | "below" | "beside";
}

const GAP = 10;
const EDGE = 12;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
const overlaps = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function placeTip(anchor: Box, size: { readonly w: number; readonly h: number }, view: { readonly w: number; readonly h: number }, keepClear: readonly Box[]): TipSpot | null {
  const left = clamp(anchor.left, EDGE, view.w - size.w - EDGE);
  const middle = clamp((anchor.top + anchor.bottom - size.h) / 2, EDGE, view.h - size.h - EDGE);
  const spots: readonly TipSpot[] = [
    { left, top: anchor.bottom + GAP, from: "below" },
    { left, top: anchor.top - GAP - size.h, from: "above" },
    { left: anchor.right + GAP, top: middle, from: "beside" },
    { left: anchor.left - GAP - size.w, top: middle, from: "beside" },
  ];
  return spots.find((spot) => {
    const box = { left: spot.left, top: spot.top, right: spot.left + size.w, bottom: spot.top + size.h };
    const inside = box.left >= EDGE && box.top >= EDGE && box.right <= view.w - EDGE && box.bottom <= view.h - EDGE;
    return inside && !keepClear.some((area) => overlaps(box, area));
  }) ?? null;
}
