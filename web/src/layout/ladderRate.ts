import { rectsForArea } from "./canvas/arrange";
import { minWindowSize, workArea, type Area } from "./canvas/geometry";
import { carryRatios } from "./dock/carry";
import { shiftColumns, splitShape } from "./dock/columns";
import { fitDock, type WindowList } from "./dock/fit";
import { floatRects } from "./dock/floats";
import { isLadderKind, type LadderKind, WINDOW_BORDER_X, type WindowId, type WindowKind, type WindowRef } from "./kinds";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { CanvasPlacement, DockPlacement, Placement, Rect } from "./placement";
import { WINDOW_WIDTH_STEPS } from "./windowSteps";

export type LadderRateChange = { show: boolean; windows: WindowList; mode: LayoutMode; room: PlacementRoom };
export type DockMemory = ReadonlyMap<string, DockPlacement>;
export type ShiftedPlacement = { placement: Placement; remembered: readonly [string, DockPlacement] | null };

const LADDER_RATE_WIDTH = 48;

const BOOK_RATE_SHOWN_FROM = 320;

const RATE_SHOWN_FROM: Readonly<Record<LadderKind, number>> = Object.freeze({ book: BOOK_RATE_SHOWN_FROM + WINDOW_BORDER_X, order: WINDOW_WIDTH_STEPS.W2 + WINDOW_BORDER_X });

function rateWidthChange(kinds: readonly WindowKind[], width: number, show: boolean): number {
  const ladders = kinds.filter(isLadderKind);
  if (ladders.length === 0) return 0;
  const change = show ? LADDER_RATE_WIDTH : -LADDER_RATE_WIDTH;
  const shownFrom = Math.min(...ladders.map((kind) => RATE_SHOWN_FROM[kind]));
  const rateShownAfter = show ? width + change >= shownFrom : width >= shownFrom;
  return rateShownAfter ? change : 0;
}

const ladderWindows = (windows: readonly WindowRef[]): readonly WindowRef[] => windows.filter(({ kind }) => isLadderKind(kind));

function widened(stored: Rect, drawn: Rect, window: WindowRef, change: number, area: Area): Rect {
  const w = Math.max(minWindowSize(window.kind, window.ladderDensity).w, drawn.w + change);
  return { ...stored, x: drawn.x / area.w, w: w / area.w };
}

function shiftCanvas(canvas: CanvasPlacement, { show, windows, room }: LadderRateChange): CanvasPlacement {
  const drawn = rectsForArea(canvas, windows, room.canvas);
  const moved = ladderWindows(windows).flatMap((window): [WindowId, Rect][] => {
    const stored = canvas.rects[window.id];
    const box = drawn[window.id];
    const change = box ? rateWidthChange([window.kind], box.w, show) : 0;
    return stored && box && change !== 0 ? [[window.id, widened(stored, box, window, change, room.canvas)]] : [];
  });
  return moved.length === 0 ? canvas : { ...canvas, rects: { ...canvas.rects, ...Object.fromEntries(moved) } };
}

function shiftFloats(dock: DockPlacement, { show, windows, room }: LadderRateChange): DockPlacement["floats"] {
  const area = workArea(room.dock.area.w, room.dock.area.h);
  const ladders = new Map(ladderWindows(windows).map((window) => [window.id, window]));
  if (!area || !dock.floats.some(({ window }) => ladders.has(window))) return dock.floats;
  const drawn = floatRects(dock, windows, area);
  return dock.floats.map((float) => {
    const window = ladders.get(float.window);
    const box = drawn[float.window];
    const change = window && box ? rateWidthChange([window.kind], box.w, show) : 0;
    return window && box && change !== 0 ? { ...float, rect: widened(float.rect, box, window, change, area) } : float;
  });
}

function shiftDock(dock: DockPlacement, change: LadderRateChange, memory: DockMemory): DockPlacement {
  const { show, windows, room } = change;
  const remembered = memory.get(splitShape(dock.root));
  const kindOf = new Map(windows.map(({ id, kind }) => [id, kind]));
  const columns = remembered
    ? carryRatios(dock, dock, remembered)
    : shiftColumns(dock, {
        changeFor: (tabs, width) => rateWidthChange(tabs.flatMap((tab) => kindOf.get(tab) ?? []), width, show),
        space: { ...room.dock, windows },
      });
  const floats = shiftFloats(dock, change);
  return columns === dock && floats === dock.floats ? dock : { root: columns.root, floats };
}

export function shiftForLadderRate(placement: Placement, change: LadderRateChange, memory: DockMemory): ShiftedPlacement {
  if (ladderWindows(change.windows).length === 0) return { placement, remembered: null };
  const before = placement.dock || change.mode === "dock" ? fitDock(placement.dock, change.windows) : null;
  const after = before && shiftDock(before, change, memory);
  const dock = after === before ? placement.dock : after;
  const canvas = placement.canvas && shiftCanvas(placement.canvas, change);
  return {
    placement: dock === placement.dock && canvas === placement.canvas ? placement : { ...placement, dock, canvas },
    remembered: before && after && [splitShape(after.root), before],
  };
}
