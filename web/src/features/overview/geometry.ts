import type { WindowId, WindowKind } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";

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

export interface ScaledBox extends Rect {
  readonly k: number;
}

const NAME_ROW = 52;
const LARGEST_SCALE = 0.7;
const SMALLEST_SCALE = 0.3;
const BELOW_PLANE = 184;
const CARD_GAP = 36;
const ASIDE_GAP = 18;
const ASIDE_NAME = 26;
const DOCK_ROOM = 58;
const ASIDE_MIN_HEIGHT = 32;
const ASIDE_SIDE_PAD = 24;

export function planeGeometry(stage: StageSize): PlaneGeometry {
  const fitting = (stage.h - NAME_ROW - BELOW_PLANE) / Math.max(1, stage.h);
  const k = Math.max(SMALLEST_SCALE, Math.min(LARGEST_SCALE, fitting));
  const w = stage.w * k;
  return { x: (stage.w - w) / 2, y: NAME_ROW, w, h: stage.h * k, k };
}

export const cardShift = (index: number, at: number, plane: PlaneGeometry): number => (index - at) * (plane.w + CARD_GAP);

export const planeTransform = (plane: PlaneGeometry, shift = 0): string =>
  `translate3d(${plane.x + shift}px, ${plane.y}px, 0) scale(${plane.k})`;

export function asideRow(stage: StageSize, plane: PlaneGeometry, windows: readonly { readonly id: WindowId; readonly rect: Rect }[]): ReadonlyMap<WindowId, ScaledBox> {
  if (windows.length === 0) return new Map();
  const top = plane.y + plane.h + ASIDE_GAP;
  const gaps = ASIDE_GAP * (windows.length - 1);
  const ratios = windows.reduce((sum, { rect }) => sum + rect.w / rect.h, 0);
  const tallest = Math.max(ASIDE_MIN_HEIGHT, stage.h - top - ASIDE_NAME - DOCK_ROOM);
  const height = Math.min(tallest, (stage.w - ASIDE_SIDE_PAD * 2 - gaps) / ratios);
  let x = (stage.w - ratios * height - gaps) / 2;
  return new Map(windows.map(({ id, rect }) => {
    const w = (rect.w / rect.h) * height;
    const box: ScaledBox = { x, y: top, w, h: height, k: height / rect.h };
    x += w + ASIDE_GAP;
    return [id, box];
  }));
}

export const boxOnPlane = (rect: Rect, plane: PlaneGeometry): ScaledBox => ({
  x: plane.x + rect.x * plane.k,
  y: plane.y + rect.y * plane.k,
  w: rect.w * plane.k,
  h: rect.h * plane.k,
  k: plane.k,
});

export function transformOnPlane(rect: Rect, box: ScaledBox, plane: PlaneGeometry): string {
  const x = (box.x - plane.x) / plane.k - rect.x;
  const y = (box.y - plane.y) / plane.k - rect.y;
  return `translate(${x}px, ${y}px) scale(${box.k / plane.k})`;
}

type KindColumns = readonly { readonly kinds: readonly WindowKind[] }[];

export function stepKind(columns: KindColumns, from: WindowKind | null, key: string): WindowKind | null {
  const column = columns.findIndex(({ kinds }) => from !== null && kinds.includes(from));
  if (column < 0 || from === null) return columns[0]?.kinds[0] ?? null;
  const row = columns[column]!.kinds.indexOf(from);
  if (key === "ArrowUp" || key === "ArrowDown") {
    const all = columns.flatMap(({ kinds }) => kinds);
    const next = all.indexOf(from) + (key === "ArrowDown" ? 1 : -1);
    return all[Math.max(0, Math.min(all.length - 1, next))]!;
  }
  const side = columns[column + (key === "ArrowRight" ? 1 : -1)];
  return side ? side.kinds[Math.min(row, side.kinds.length - 1)]! : from;
}
