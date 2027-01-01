import { clamp, keepHeadInArea, minWindowSize, toPx, toRatio, workArea, type Area } from "./canvas/geometry";
import { alongOf, type SplitDir } from "./dock/axis";
import { fitDock, type WindowList } from "./dock/fit";
import { floatMinSize } from "./dock/floats";
import { dockMinSize, leadLength, ratioForLead, wholePixels, windowMinSize, type DockSpace } from "./dock/geometry";
import { groupOfWindow } from "./dock/tree";
import type { WindowId, WindowRef } from "./kinds";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { CanvasPlacement, DockNode, DockPlacement, Placement, Rect } from "./placement";

export interface PlacementGrowthInput {
  readonly dir: SplitDir;
  readonly targets: readonly WindowRef[];
  readonly windows: WindowList;
  readonly mode: LayoutMode;
  readonly room: PlacementRoom;
}

export interface PlacementGrowthResult {
  readonly placement: Placement;
  readonly undersized: number;
}

function canvasNeed(window: WindowRef, dir: SplitDir): number {
  const min = alongOf(dir, minWindowSize(window.kind, window.ladderDensity, window.minWidth));
  return window.outerMin ? Math.max(min, alongOf(dir, window.outerMin)) : min;
}

function grownRectAlong(stored: Rect, need: number, dir: SplitDir, area: Area): Rect {
  const px = toPx(stored, area);
  const extent = alongOf(dir, area);
  const target = Math.min(need, extent);
  if (alongOf(dir, px) >= target) return stored;
  if (dir === "row") {
    const x = clamp(px.x, Math.min(px.x, 0), Math.max(0, area.w - target));
    const kept = keepHeadInArea({ ...px, x, w: target }, area);
    const ratio = toRatio(kept, area);
    return kept.y === px.y ? { ...stored, x: ratio.x, w: ratio.w } : ratio;
  }
  const y = clamp(px.y, Math.min(px.y, 0), Math.max(0, area.h - target));
  const kept = keepHeadInArea({ ...px, y, h: target }, area);
  const ratio = toRatio(kept, area);
  return kept.x === px.x ? { ...stored, y: ratio.y, h: ratio.h } : ratio;
}

function growCanvasAlong(
  canvas: CanvasPlacement,
  targets: readonly WindowRef[],
  dir: SplitDir,
  mode: LayoutMode,
  area: Area,
): { canvas: CanvasPlacement; undersized: number } {
  let undersized = 0;
  const extent = alongOf(dir, area);
  const grown: [WindowId, Rect][] = [];
  for (const window of targets) {
    const stored = canvas.rects[window.id];
    if (!stored) continue;
    const need = canvasNeed(window, dir);
    if (mode === "canvas" && need > extent) undersized += 1;
    const next = grownRectAlong(stored, need, dir, area);
    if (next !== stored) grown.push([window.id, next]);
  }
  return {
    canvas: grown.length === 0 ? canvas : { ...canvas, rects: { ...canvas.rects, ...Object.fromEntries(grown) } },
    undersized,
  };
}

function growFloatsAlong(
  dock: DockPlacement,
  windows: readonly WindowRef[],
  targetSet: ReadonlySet<WindowId>,
  dir: SplitDir,
  mode: LayoutMode,
  room: PlacementRoom,
): { floats: DockPlacement["floats"]; undersized: number } {
  const area = workArea(room.dock.area.w, room.dock.area.h);
  if (!area || !dock.floats.some((float) => float.tabs.some((tab) => targetSet.has(tab)))) {
    return { floats: dock.floats, undersized: 0 };
  }
  const extent = alongOf(dir, area);
  let changed = false;
  let undersized = 0;
  const floats = dock.floats.map((float) => {
    if (!float.tabs.some((tab) => targetSet.has(tab))) return float;
    const need = alongOf(dir, floatMinSize(float, windows, area));
    if (mode === "dock") {
      const unclamped = Math.max(
        0,
        ...float.tabs.flatMap((tab) => {
          const ref = windows.find((candidate) => candidate.id === tab);
          return ref ? [canvasNeed(ref, dir)] : [];
        }),
      );
      if (unclamped > extent) undersized += 1;
    }
    const next = grownRectAlong(float.rect, need, dir, area);
    if (next === float.rect) return float;
    changed = true;
    return { ...float, rect: next };
  });
  return { floats: changed ? floats : dock.floats, undersized };
}

function containsTarget(node: DockNode, targetSet: ReadonlySet<WindowId>): boolean {
  if (node.kind === "group") return node.tabs.some((tab) => targetSet.has(tab));
  return containsTarget(node.first, targetSet) || containsTarget(node.second, targetSet);
}

function growDockNode(
  node: DockNode,
  length: number,
  dir: SplitDir,
  space: Pick<DockSpace, "gap" | "windows">,
  targetSet: ReadonlySet<WindowId>,
): DockNode {
  if (node.kind === "group") return node;
  if (node.dir !== dir) {
    const first = growDockNode(node.first, length, dir, space, targetSet);
    const second = growDockNode(node.second, length, dir, space, targetSet);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  }
  const savedLead = leadLength(node.ratio, length, space.gap);
  const firstMin = alongOf(dir, dockMinSize(node.first, space));
  const secondMin = alongOf(dir, dockMinSize(node.second, space));
  const maxLead = length - space.gap - secondMin;
  let lead = savedLead;
  if (firstMin <= maxLead) {
    if (savedLead < firstMin && containsTarget(node.first, targetSet)) lead = firstMin;
    else if (savedLead > maxLead && containsTarget(node.second, targetSet)) lead = maxLead;
  }
  const ratio = lead === savedLead ? node.ratio : ratioForLead(lead, length, space.gap);
  const rest = length - lead - Math.min(space.gap, length - lead);
  const first = growDockNode(node.first, lead, dir, space, targetSet);
  const second = growDockNode(node.second, rest, dir, space, targetSet);
  return ratio === node.ratio && first === node.first && second === node.second ? node : { ...node, ratio, first, second };
}

function growDockAlong(
  dock: DockPlacement,
  targets: readonly WindowRef[],
  targetSet: ReadonlySet<WindowId>,
  { dir, windows, mode, room }: Omit<PlacementGrowthInput, "targets">,
): { dock: DockPlacement; undersized: number } {
  const px = wholePixels(room.dock);
  const extent = alongOf(dir, px.area);
  const root = px.area.w > 0 && px.area.h > 0
    ? growDockNode(dock.root, extent, dir, { gap: px.gap, windows }, targetSet)
    : dock.root;
  const floated = growFloatsAlong(dock, windows, targetSet, dir, mode, room);
  let undersized = floated.undersized;
  if (mode === "dock" && extent > 0) {
    for (const ref of targets) {
      if (groupOfWindow(root, ref.id) && alongOf(dir, windowMinSize(windows, ref.id)) > extent) {
        undersized += 1;
      }
    }
  }
  const next = root === dock.root && floated.floats === dock.floats ? dock : { root, floats: floated.floats };
  return { dock: next, undersized };
}

export function growPlacementAxis(placement: Placement, input: PlacementGrowthInput): PlacementGrowthResult {
  if (input.targets.length === 0) return { placement, undersized: 0 };
  const targetSet = new Set(input.targets.map((window) => window.id));
  const before = placement.dock || input.mode === "dock" ? fitDock(placement.dock, input.windows) : null;
  const dockResult = before ? growDockAlong(before, input.targets, targetSet, input) : null;
  const dock = dockResult && dockResult.dock !== before ? dockResult.dock : placement.dock;
  const canvasResult = placement.canvas ? growCanvasAlong(placement.canvas, input.targets, input.dir, input.mode, input.room.canvas) : null;
  const canvas = canvasResult ? canvasResult.canvas : placement.canvas;
  const undersized = (input.mode === "dock" ? dockResult?.undersized ?? 0 : 0)
    + (input.mode === "canvas" ? canvasResult?.undersized ?? 0 : 0);
  const next = dock === placement.dock && canvas === placement.canvas ? placement : { ...placement, dock, canvas };
  return { placement: next, undersized };
}
