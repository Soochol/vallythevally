import { dockWindowMinSize, type WindowId, type WindowRef } from "../kinds";
import type { DockNode, DockPlacement, Rect } from "../placement";
import { listGroups, rewriteGroups, updateSplit, type GroupNode, type SplitNode, type SplitPath } from "./tree";

export type Size = { w: number; h: number };
export type DockSpace = { area: Size; gap: number; windows: readonly WindowRef[] };

export function windowMinSize(windows: readonly WindowRef[], window: WindowId): Size {
  const ref = windows.find((candidate) => candidate.id === window);
  if (!ref) throw new Error(`창 목록에 없는 창 ${window}의 최소 크기를 찾았습니다`);
  const min = dockWindowMinSize(ref.kind, ref.ladderDensity, ref.minWidth);
  return ref.outerMin ? { w: Math.max(min.w, ref.outerMin.w), h: Math.max(min.h, ref.outerMin.h) } : min;
}

export function tabsMinSize(windows: readonly WindowRef[], tabs: readonly WindowId[]): Size {
  const sizes = tabs.map((tab) => windowMinSize(windows, tab));
  return { w: Math.max(...sizes.map((size) => size.w)), h: Math.max(...sizes.map((size) => size.h)) };
}

export function dockMinSize(node: DockNode, space: Pick<DockSpace, "gap" | "windows">): Size {
  if (node.kind === "group") return tabsMinSize(space.windows, node.tabs);
  const first = dockMinSize(node.first, space);
  const second = dockMinSize(node.second, space);
  return node.dir === "row"
    ? { w: first.w + second.w + space.gap, h: Math.max(first.h, second.h) }
    : { w: Math.max(first.w, second.w), h: first.h + second.h + space.gap };
}

export const leadLength = (ratio: number, along: number, gap: number): number =>
  Math.max(0, Math.min(along, Math.round(ratio * (along + gap)) - gap));

export const ratioForLead = (lead: number, along: number, gap: number): number => (lead + gap) / (along + gap);

function splitFits(ratio: number, along: number, gap: number, firstMin: number, secondMin: number): boolean {
  const lead = leadLength(ratio, along, gap);
  return lead >= firstMin && along - lead - Math.min(gap, along - lead) >= secondMin;
}

const ROUNDING_STEPS = 3;

function leastAlong(ratio: number, gap: number, firstMin: number, secondMin: number): number {
  const floor = firstMin + gap + secondMin;
  let along = Math.max(floor, Math.ceil((firstMin + gap - 0.5) / ratio) - gap, Math.floor((secondMin + gap - 0.5) / (1 - ratio)) + 1 - gap);
  for (let step = 0; step < ROUNDING_STEPS && along > floor && splitFits(ratio, along - 1, gap, firstMin, secondMin); step += 1) along -= 1;
  for (let step = 0; step < ROUNDING_STEPS && !splitFits(ratio, along, gap, firstMin, secondMin); step += 1) along += 1;
  return along;
}

export function heldMinSize(node: DockNode, space: Pick<DockSpace, "gap" | "windows">): Size {
  if (node.kind === "group") return tabsMinSize(space.windows, node.tabs);
  const first = heldMinSize(node.first, space);
  const second = heldMinSize(node.second, space);
  return node.dir === "row"
    ? { w: leastAlong(node.ratio, space.gap, first.w, second.w), h: Math.max(first.h, second.h) }
    : { w: Math.max(first.w, second.w), h: leastAlong(node.ratio, space.gap, first.h, second.h) };
}

export function wholePixels<T extends Pick<DockSpace, "area" | "gap">>(space: T): T {
  const whole = (length: number, round: (x: number) => number) => (Number.isFinite(length) ? Math.max(0, round(length)) : 0);
  return { ...space, area: { w: whole(space.area.w, Math.floor), h: whole(space.area.h, Math.floor) }, gap: whole(space.gap, Math.round) };
}

export type GroupBox = { group: GroupNode; rect: Rect };
export type GutterBox = { path: SplitPath; node: SplitNode; bounds: Rect; rect: Rect };
export type DockLayout = { groups: GroupBox[]; gutters: GutterBox[] };

function splitRects(split: SplitNode, rect: Rect, gap: number): { first: Rect; gutter: Rect; second: Rect } {
  const row = split.dir === "row";
  const along = row ? rect.w : rect.h;
  const lead = leadLength(split.ratio, along, gap);
  const gutter = Math.min(gap, along - lead);
  const cut = (offset: number, length: number): Rect =>
    row ? { x: rect.x + offset, y: rect.y, w: length, h: rect.h } : { x: rect.x, y: rect.y + offset, w: rect.w, h: length };
  return { first: cut(0, lead), gutter: cut(lead, gutter), second: cut(lead + gutter, along - lead - gutter) };
}

export function layoutDock(root: DockNode, area: Size, gap: number): DockLayout {
  const space = wholePixels({ area, gap });
  const layout: DockLayout = { groups: [], gutters: [] };
  const visit = (node: DockNode, rect: Rect, path: SplitPath) => {
    if (node.kind === "group") {
      layout.groups.push({ group: node, rect });
      return;
    }
    const parts = splitRects(node, rect, space.gap);
    layout.gutters.push({ path, node, bounds: rect, rect: parts.gutter });
    visit(node.first, parts.first, [...path, "first"]);
    visit(node.second, parts.second, [...path, "second"]);
  };
  visit(root, { x: 0, y: 0, ...space.area }, []);
  return layout;
}

export type DrawnDock = { dock: DockPlacement; folds: number };

function overflowOf(root: DockNode, space: DockSpace): number {
  const least = dockMinSize(root, space);
  return Math.max(0, least.w - space.area.w) + Math.max(0, least.h - space.area.h);
}

function foldInto(lone: GroupNode, sibling: DockNode, leads: boolean): DockNode {
  const groups = listGroups(sibling);
  const target = leads ? groups[0] : groups.at(-1);
  return rewriteGroups(sibling, (group) => (group === target ? { ...group, tabs: leads ? [...lone.tabs, ...group.tabs] : [...group.tabs, ...lone.tabs] } : group));
}

function foldGroup(node: DockNode, id: string): DockNode {
  if (node.kind === "group") return node;
  if (node.first.kind === "group" && node.first.id === id) return foldInto(node.first, node.second, true);
  if (node.second.kind === "group" && node.second.id === id) return foldInto(node.second, node.first, false);
  const first = foldGroup(node.first, id);
  const second = foldGroup(node.second, id);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function overflowGroups(node: DockNode, dir: SplitNode["dir"], limit: number, space: DockSpace): GroupNode[] {
  if (node.kind === "group") return [];
  const along = (size: Size) => (dir === "row" ? size.w : size.h);
  if (along(dockMinSize(node, space)) <= limit) return [];
  if (node.dir !== dir) return [...overflowGroups(node.first, dir, limit, space), ...overflowGroups(node.second, dir, limit, space)];
  const firstMin = along(dockMinSize(node.first, space));
  const secondMin = along(dockMinSize(node.second, space));
  const direct = [
    ...(node.first.kind === "group" ? [node.first] : []),
    ...(node.second.kind === "group" ? [node.second] : []),
    ...overflowGroups(node.first, dir, limit - space.gap - secondMin, space),
    ...overflowGroups(node.second, dir, limit - space.gap - firstMin, space),
  ];
  return direct.length > 0 ? direct : listGroups(node);
}

function foldToFit(root: DockNode, space: DockSpace): { root: DockNode; folds: number } {
  let current = root;
  let folds = 0;
  for (let over = overflowOf(current, space); over > 0 && current.kind === "split"; over = overflowOf(current, space)) {
    const groups = listGroups(current).reverse();
    let relieved = groups.map((group) => foldGroup(current, group.id)).find((tried) => overflowOf(tried, space) < over);
    if (!relieved) {
      const least = dockMinSize(current, space);
      const ids = new Set<string>([
        ...(least.w > space.area.w ? overflowGroups(current, "row", space.area.w, space) : []),
        ...(least.h > space.area.h ? overflowGroups(current, "column", space.area.h, space) : []),
      ].map((group) => group.id));
      const target = groups.find((group) => ids.has(group.id));
      relieved = target ? foldGroup(current, target.id) : undefined;
    }
    if (!relieved || relieved === current) break;
    current = relieved;
    folds += 1;
  }
  return { root: current, folds };
}

function pickTab(root: DockNode, before: DockNode, pick: WindowId | null): DockNode {
  if (pick === null) return root;
  const tabCounts = new Map(listGroups(before).map((group) => [group.id, group.tabs.length]));
  return rewriteGroups(root, (group) => (group.tabs.length > (tabCounts.get(group.id) ?? 0) && group.tabs.includes(pick) && group.active !== pick ? { ...group, active: pick } : group));
}

function pressNode(node: DockNode, size: Size, space: DockSpace): DockNode {
  if (node.kind === "group") return node;
  const row = node.dir === "row";
  const along = row ? size.w : size.h;
  const firstMin = dockMinSize(node.first, space);
  const secondMin = dockMinSize(node.second, space);
  const firstLeast = row ? firstMin.w : firstMin.h;
  const secondLeast = row ? secondMin.w : secondMin.h;
  const savedLead = leadLength(node.ratio, along, space.gap);
  const lead = firstLeast + space.gap + secondLeast > along ? savedLead : Math.max(firstLeast, Math.min(along - space.gap - secondLeast, savedLead));
  const ratio = lead === savedLead ? node.ratio : ratioForLead(lead, along, space.gap);
  const rest = along - lead - Math.min(space.gap, along - lead);
  const first = pressNode(node.first, row ? { w: lead, h: size.h } : { w: size.w, h: lead }, space);
  const second = pressNode(node.second, row ? { w: rest, h: size.h } : { w: size.w, h: rest }, space);
  return ratio === node.ratio && first === node.first && second === node.second ? node : { ...node, ratio, first, second };
}

export function drawDock(dock: DockPlacement, space: DockSpace, pick: WindowId | null = null): DrawnDock {
  const px = wholePixels(space);
  if (px.area.w <= 0 || px.area.h <= 0) return { dock, folds: 0 };
  const folded = foldToFit(dock.root, px);
  const root = pressNode(pickTab(folded.root, dock.root, pick), px.area, px);
  return { dock: root === dock.root ? dock : { ...dock, root }, folds: folded.folds };
}

export type DividerResult = { dock: DockPlacement; clamped: boolean };

export function moveDivider(dock: DockPlacement, path: SplitPath, ratio: number, space: DockSpace): DividerResult {
  const px = wholePixels(space);
  const box = layoutDock(dock.root, px.area, px.gap).gutters.find((gutter) => gutter.path.join() === path.join());
  if (!box || Number.isNaN(ratio)) return { dock, clamped: false };
  const row = box.node.dir === "row";
  const along = row ? box.bounds.w : box.bounds.h;
  const firstMin = heldMinSize(box.node.first, px);
  const secondMin = heldMinSize(box.node.second, px);
  const firstLeast = row ? firstMin.w : firstMin.h;
  const secondLeast = row ? secondMin.w : secondMin.h;
  if (firstLeast + px.gap + secondLeast > along) return { dock, clamped: true };
  const next = Math.max(ratioForLead(firstLeast, along, px.gap), Math.min(ratioForLead(along - px.gap - secondLeast, along, px.gap), ratio));
  const clamped = next !== ratio;
  if (next === box.node.ratio) return { dock, clamped };
  return { dock: { ...dock, root: updateSplit(dock.root, path, (node) => ({ ...node, ratio: next })) }, clamped };
}

export type Edge = "left" | "right" | "top" | "bottom";
export type DropZone = Edge | "center";
export type DropTarget = { zone: DropZone; preview: Rect };

export const EDGE_ZONE_SHARE = 0.33;

export function edgePreview(rect: Rect, edge: Edge): Rect {
  switch (edge) {
    case "left":
      return { ...rect, w: rect.w / 2 };
    case "right":
      return { ...rect, x: rect.x + rect.w / 2, w: rect.w / 2 };
    case "top":
      return { ...rect, h: rect.h / 2 };
    case "bottom":
      return { ...rect, y: rect.y + rect.h / 2, h: rect.h / 2 };
    default: {
      const _exhaustive: never = edge;
      return _exhaustive;
    }
  }
}

export function dropTarget(rect: Rect, point: { x: number; y: number }): DropTarget {
  const dx = (point.x - rect.x) / rect.w;
  const dy = (point.y - rect.y) / rect.h;
  const distances: [Edge, number][] = [["left", dx], ["right", 1 - dx], ["top", dy], ["bottom", 1 - dy]];
  const [edge, distance] = distances.reduce((near, candidate) => (candidate[1] < near[1] ? candidate : near));
  return distance < EDGE_ZONE_SHARE ? { zone: edge, preview: edgePreview(rect, edge) } : { zone: "center", preview: rect };
}
