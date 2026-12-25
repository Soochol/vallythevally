import { fitCanvas, rectsForArea } from "../../layout/canvas/arrange";
import { boundingRect } from "../../layout/canvas/geometry";
import { fitDock } from "../../layout/dock/fit";
import { floatRects } from "../../layout/dock/floats";
import { drawDock, layoutDock } from "../../layout/dock/geometry";
import type { WindowId, WindowRef } from "../../layout/kinds";
import type { Placement, Rect } from "../../layout/placement";
import { setRegion, type SetSide } from "../../layout/symbolSet";
import { visibleDock, visibleWindows } from "../../layout/tucked";
import { windowRefs, type WindowState } from "../../stores/layout";
import type { SetSurface } from "../../stores/symbolSetPlan";
import { DOCK_GAP } from "./size";

type Drawing = { shown: WindowRef[]; rects: ReadonlyMap<WindowId, Rect> };

const SIDE_ZONE = { inset: 6, width: 104, top: 0.3, height: 0.4 };
const BOTTOM_ZONE = { inset: 8, height: 52, left: 0.2, width: 0.34 };

function draw(windows: readonly WindowState[], placement: Placement, surface: SetSurface): Drawing {
  const refs = windowRefs(windows);
  const visible = visibleWindows(refs, placement);
  if (surface.mode === "canvas") {
    const drawn = rectsForArea(fitCanvas(placement.canvas, refs, surface.area), visible, surface.area);
    return { shown: visible, rects: new Map(visible.flatMap(({ id }) => (drawn[id] ? [[id, drawn[id]] as const] : []))) };
  }
  const space = { area: surface.area, gap: DOCK_GAP, windows: refs };
  const dock = drawDock(visibleDock(fitDock(placement.dock, refs), placement.tucked), space, null).dock;
  const floating = floatRects(dock, refs, surface.area);
  const holders = [
    ...layoutDock(dock.root, surface.area, DOCK_GAP).groups.map(({ group, rect }) => ({ ...group, rect })),
    ...dock.floats.map((float) => ({ ...float, rect: floating[float.id]! })),
  ];
  const fronts = new Set(holders.map(({ active }) => active));
  return {
    shown: visible.filter(({ id }) => fronts.has(id)),
    rects: new Map(holders.flatMap(({ tabs, rect }) => tabs.map((tab) => [tab, rect] as const))),
  };
}

export function setDropZones(windows: readonly WindowState[], placement: Placement, surface: SetSurface): Record<SetSide, Rect> | null {
  const { shown, rects } = draw(windows, placement, surface);
  const region = setRegion(shown, rects);
  if (!region) return null;
  return {
    left: { x: region.x + SIDE_ZONE.inset, y: region.y + region.h * SIDE_ZONE.top, w: SIDE_ZONE.width, h: region.h * SIDE_ZONE.height },
    bottom: { x: region.x + region.w * BOTTOM_ZONE.left, y: region.y + region.h - BOTTOM_ZONE.height - BOTTOM_ZONE.inset, w: region.w * BOTTOM_ZONE.width, h: BOTTOM_ZONE.height },
  };
}

export function arrivalRect(windows: readonly WindowState[], placement: Placement, surface: SetSurface, added: readonly WindowId[]): Rect | null {
  const { rects } = draw(windows, placement, surface);
  const [first, ...rest] = added.flatMap((id) => rects.get(id) ?? []);
  return first ? boundingRect([first, ...rest]) : null;
}
