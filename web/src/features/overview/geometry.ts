export interface StageSize {
  readonly w: number;
  readonly h: number;
}

export interface PlaneGeometry {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly k: number;
}

export interface OverviewGeometry {
  readonly names: { readonly x: number; readonly w: number };
  readonly plane: PlaneGeometry;
}

const LARGEST_SCALE = 0.7;
const SMALLEST_SCALE = 0.2;
const NARROW_STAGE = 1100;
const NARROW_PAD = 20;
const WIDE_PAD = 44;
const NAMES_SHARE = 0.27;
const NARROWEST_NAMES = 240;
const WIDEST_NAMES = 380;
const NAMES_GAP = 24;
const CAPTION_ROOM = 100;
const EDGE_ROOM = 16;

export function overviewGeometry(stage: StageSize): OverviewGeometry {
  const pad = stage.w < NARROW_STAGE ? NARROW_PAD : WIDE_PAD;
  const names = { x: pad, w: Math.max(NARROWEST_NAMES, Math.min(WIDEST_NAMES, stage.w * NAMES_SHARE)) };
  const left = names.x + names.w + NAMES_GAP;
  const room = { w: stage.w - left - pad, h: stage.h - CAPTION_ROOM - EDGE_ROOM * 2 };
  const k = Math.max(SMALLEST_SCALE, Math.min(LARGEST_SCALE, room.w / Math.max(1, stage.w), room.h / Math.max(1, stage.h)));
  const w = stage.w * k;
  const h = stage.h * k;
  return { names, plane: { x: left + Math.max(0, room.w - w) / 2, y: EDGE_ROOM + Math.max(0, room.h - h) / 2, w, h, k } };
}

export const planeTransform = (plane: PlaneGeometry): string =>
  `translate3d(${plane.x}px, ${plane.y}px, 0) scale(${plane.k})`;
