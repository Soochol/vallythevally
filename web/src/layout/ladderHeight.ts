import { clamp, effectiveMinWindowSize, keepHeadInArea, toPx, toRatio, workArea, type Area } from "./canvas/geometry";
import { fitDock, type WindowList } from "./dock/fit";
import { floatMinSize } from "./dock/floats";
import { dockMinSize, leadLength, ratioForLead, wholePixels, type DockSpace } from "./dock/geometry";
import { isLadderKind, type WindowId, type WindowRef } from "./kinds";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { CanvasPlacement, DockNode, DockPlacement, Placement, Rect } from "./placement";

export type LadderHeightChange = { windows: WindowList; mode: LayoutMode; room: PlacementRoom };

const ladderWindows = (windows: readonly WindowRef[]): readonly WindowRef[] => windows.filter(({ kind }) => isLadderKind(kind));

function grownRectForHeight(stored: Rect, needH: number, area: Area): Rect {
  const px = toPx(stored, area);
  if (px.h >= needH) return stored;
  const h = needH;
  const y = clamp(px.y, Math.min(px.y, 0), Math.max(0, area.h - h));
  const kept = keepHeadInArea({ ...px, y, h }, area);
  const ratio = toRatio(kept, area);
  return kept.x === px.x ? { ...stored, y: ratio.y, h: ratio.h } : ratio;
}

function grownRect(stored: Rect, window: WindowRef, area: Area): Rect {
  return grownRectForHeight(stored, effectiveMinWindowSize(window.kind, area, window.ladderDensity).h, area);
}

function growCanvas(canvas: CanvasPlacement, { windows, room }: LadderHeightChange): CanvasPlacement {
  const grown = ladderWindows(windows).flatMap((window): [WindowId, Rect][] => {
    const stored = canvas.rects[window.id];
    if (!stored) return [];
    const next = grownRect(stored, window, room.canvas);
    return next === stored ? [] : [[window.id, next]];
  });
  return grown.length === 0 ? canvas : { ...canvas, rects: { ...canvas.rects, ...Object.fromEntries(grown) } };
}

function growFloats(dock: DockPlacement, { windows, room }: LadderHeightChange): DockPlacement["floats"] {
  const area = workArea(room.dock.area.w, room.dock.area.h);
  const ladders = new Set(ladderWindows(windows).map((window) => window.id));
  if (!area || !dock.floats.some((float) => float.tabs.some((tab) => ladders.has(tab)))) return dock.floats;
  let changed = false;
  const floats = dock.floats.map((float) => {
    if (!float.tabs.some((tab) => ladders.has(tab))) return float;
    const next = grownRectForHeight(float.rect, floatMinSize(float, windows, area).h, area);
    if (next === float.rect) return float;
    changed = true;
    return { ...float, rect: next };
  });
  return changed ? floats : dock.floats;
}

function containsLadder(node: DockNode, ladderIds: ReadonlySet<WindowId>): boolean {
  if (node.kind === "group") return node.tabs.some((tab) => ladderIds.has(tab));
  return containsLadder(node.first, ladderIds) || containsLadder(node.second, ladderIds);
}

function growColumnNode(node: DockNode, height: number, space: Pick<DockSpace, "gap" | "windows">, ladderIds: ReadonlySet<WindowId>): DockNode {
  if (node.kind === "group") return node;
  if (node.dir === "row") {
    const first = growColumnNode(node.first, height, space, ladderIds);
    const second = growColumnNode(node.second, height, space, ladderIds);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  }
  const savedLead = leadLength(node.ratio, height, space.gap);
  const firstMin = dockMinSize(node.first, space).h;
  const secondMin = dockMinSize(node.second, space).h;
  const maxLead = height - space.gap - secondMin;
  let lead = savedLead;
  if (firstMin <= maxLead) {
    if (savedLead < firstMin && containsLadder(node.first, ladderIds)) lead = firstMin;
    else if (savedLead > maxLead && containsLadder(node.second, ladderIds)) lead = maxLead;
  }
  const ratio = lead === savedLead ? node.ratio : ratioForLead(lead, height, space.gap);
  const rest = height - lead - Math.min(space.gap, height - lead);
  const first = growColumnNode(node.first, lead, space, ladderIds);
  const second = growColumnNode(node.second, rest, space, ladderIds);
  return ratio === node.ratio && first === node.first && second === node.second ? node : { ...node, ratio, first, second };
}

function growDock(dock: DockPlacement, change: LadderHeightChange): DockPlacement {
  const px = wholePixels(change.room.dock);
  const ladderIds = new Set(ladderWindows(change.windows).map((window) => window.id));
  const root = px.area.w > 0 && px.area.h > 0
    ? growColumnNode(dock.root, px.area.h, { gap: px.gap, windows: change.windows }, ladderIds)
    : dock.root;
  const floats = growFloats(dock, change);
  return root === dock.root && floats === dock.floats ? dock : { root, floats };
}

export function growForLadderDensity(placement: Placement, change: LadderHeightChange): Placement {
  if (ladderWindows(change.windows).length === 0) return placement;
  const before = placement.dock || change.mode === "dock" ? fitDock(placement.dock, change.windows) : null;
  const after = before && growDock(before, change);
  const dock = after === before ? placement.dock : after;
  const canvas = placement.canvas && growCanvas(placement.canvas, change);
  return dock === placement.dock && canvas === placement.canvas ? placement : { ...placement, dock, canvas };
}
