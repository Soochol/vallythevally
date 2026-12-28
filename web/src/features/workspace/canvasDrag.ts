import { clamp, overlaps, toRatio, type Area, type Size } from "../../layout/canvas/geometry";
import { resizeShared, sharedEdge, type SharedResizeInput } from "../../layout/canvas/sharedEdge";
import { HANDLE_SIDES, resizeRect, type Guides } from "../../layout/canvas/snap";
import { canvasWithVacancyFilled, emptyRectAt } from "../../layout/canvas/vacancy";
import type { WindowId } from "../../layout/kinds";
import type { CanvasPlacement, Rect } from "../../layout/placement";

export const TUCK_ZONE = 10;
export const TUCK_LABEL = "놓으면 아래에 넣어 둡니다";
export const TUCK_LAST_VISIBLE = "마지막 보이는 창은 넣어 둘 수 없습니다";
export const TUCK_LAST_DOCKED = "떠 있지 않은 창이 하나는 남아야 넣어 둘 수 있습니다";
export const tuckBand = (area: Size): Rect => ({ x: 0, y: area.h - TUCK_BAND_HEIGHT, w: area.w, h: TUCK_BAND_HEIGHT });
const TUCK_BAND_HEIGHT = 44;
const FILL_TRAVEL = 40;
const CARRIED_WIDTH = 236;
const AT_MINIMUM_TOLERANCE = 0.5;

export type CanvasResize = { rects: ReadonlyMap<WindowId, Rect>; guides: Guides; limitedBy: WindowId | null };

export function resizeOnCanvas(input: SharedResizeInput, alone: boolean): CanvasResize {
  const { rects, grabbed, handle, offset, minSizeOf, area } = input;
  if (alone) {
    const others = [...rects].filter(([id]) => id !== grabbed).map(([, rect]) => rect);
    const result = resizeRect(rects.get(grabbed)!, handle, offset, minSizeOf(grabbed), others, area);
    return { rects: new Map([[grabbed, result.rect]]), guides: result.guides, limitedBy: result.atMinimum ? grabbed : null };
  }
  const result = resizeShared(input);
  if (!result.atMinimum) return { rects: result.rects, guides: result.guides, limitedBy: null };
  const edges = sharedEdge(rects, grabbed, handle);
  const linked = [grabbed, ...[edges.x, edges.y].flatMap((sides) => (sides ? [...sides.before, ...sides.after] : []))];
  const stopped = linked.find((id) => {
    const rect = result.rects.get(id) ?? rects.get(id)!;
    const min = minSizeOf(id);
    return (HANDLE_SIDES[handle].x !== null && rect.w <= min.w + AT_MINIMUM_TOLERANCE) || (HANDLE_SIDES[handle].y !== null && rect.h <= min.h + AT_MINIMUM_TOLERANCE);
  });
  return { rects: result.rects, guides: result.guides, limitedBy: stopped ?? grabbed };
}

export type StackedWindow = { id: WindowId; rect: Rect; headHeight: number };

export type MoveLanding =
  | { kind: "free" }
  | { kind: "tuck"; refused: boolean }
  | { kind: "swap"; target: WindowId }
  | { kind: "fill"; rect: Rect };

export type MoveDrag = {
  pointer: { x: number; y: number };
  travelled: number;
  alt: boolean;
  backToFront: readonly StackedWindow[];
  min: Size;
  area: Area;
};

const holds = (rect: Rect, { x, y }: { x: number; y: number }): boolean => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;

export function moveLanding({ pointer, travelled, alt, backToFront, min, area }: MoveDrag): MoveLanding {
  if (pointer.y > area.h - TUCK_ZONE) return { kind: "tuck", refused: backToFront.length === 0 };
  const under = backToFront.findLast(({ rect }) => holds(rect, pointer));
  if (under) return pointer.y < under.rect.y + under.headHeight ? { kind: "swap", target: under.id } : { kind: "free" };
  if (alt || travelled <= FILL_TRAVEL) return { kind: "free" };
  const rect = emptyRectAt(pointer, backToFront.map((window) => window.rect), area, min);
  return rect ? { kind: "fill", rect } : { kind: "free" };
}

export type LandedMove = {
  canvas: CanvasPlacement;
  landing: MoveLanding;
  dragged: WindowId;
  from: Rect;
  moved: Rect;
  others: ReadonlyMap<WindowId, Rect>;
  area: Area;
};

export function landedCanvas({ canvas, landing, dragged, from, moved, others, area }: LandedMove): CanvasPlacement {
  const placed = (rects: Record<WindowId, Rect>): CanvasPlacement => ({ ...canvas, rects: { ...canvas.rects, ...rects } });
  switch (landing.kind) {
    case "tuck":
      return canvas;
    case "free":
      return placed({ [dragged]: toRatio(moved, area) });
    case "swap":
      return placed({ [dragged]: canvas.rects[landing.target]!, [landing.target]: canvas.rects[dragged]! });
    case "fill": {
      const next = placed({ [dragged]: toRatio(landing.rect, area) });
      return overlaps(landing.rect, from) ? next : canvasWithVacancyFilled(next, from, others, area);
    }
  }
}

export type LandingPreview = { kind: Exclude<MoveLanding["kind"], "free">; rect: Rect; label: string; sub: string | null; refused: boolean; carried: Rect & { inset: number } };

export function landingPreview(landing: MoveLanding, { pointer, backToFront, area }: MoveDrag, dragged: { size: Size; headHeight: number; grabX: number }): LandingPreview | null {
  if (landing.kind === "free") return null;
  const w = Math.min(CARRIED_WIDTH, dragged.size.w);
  const h = dragged.headHeight;
  const carried = { x: clamp(pointer.x - w / 2, 0, area.w - w), y: clamp(pointer.y - h / 2, 0, area.h - h), w, h, inset: clamp(dragged.grabX - w / 2, 0, dragged.size.w - w) };
  if (landing.kind === "tuck") return { kind: "tuck", rect: tuckBand(area), label: landing.refused ? TUCK_LAST_VISIBLE : TUCK_LABEL, sub: null, refused: landing.refused, carried };
  return landing.kind === "swap"
    ? { kind: "swap", rect: backToFront.find((window) => window.id === landing.target)!.rect, label: "자리 바꾸기", sub: "크기까지 서로 바뀝니다", refused: false, carried }
    : { kind: "fill", rect: landing.rect, label: "빈자리에 맞추기", sub: "Alt를 누르면 자유롭게 놓습니다", refused: false, carried };
}
