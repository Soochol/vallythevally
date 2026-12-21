import type { WindowId } from "../kinds";
import type { DockNode, DockPlacement, Rect } from "../placement";
import { dockMinSize, drawDock, heldMinSize, layoutDock, ratioForLead, tabsMinSize, wholePixels, type DockSpace, type Edge, type Size } from "./geometry";
import { newGroupId, nodeAt, pathOfGroup, putTab, replaceAt, singleGroup, withoutWindow, type SplitNode, type SplitPath } from "./tree";

export type SplitResult =
  | { ok: true; dock: DockPlacement }
  | { ok: false; reason: "too-small"; shortage: Size };

export const SPLIT_SHARE = 0.5;

function wrapSplit(target: DockNode, added: DockNode, edge: Edge, ratio: number): SplitNode {
  const row = edge === "left" || edge === "right";
  const leads = edge === "left" || edge === "top";
  return {
    kind: "split",
    dir: row ? "row" : "column",
    ratio,
    first: leads ? added : target,
    second: leads ? target : added,
  };
}

export function splitBeside(target: DockNode, rect: Rect, window: WindowId, edge: Edge, id: string, space: DockSpace): SplitNode | null {
  const row = edge === "left" || edge === "right";
  const leads = edge === "left" || edge === "top";
  const need = tabsMinSize(space.windows, [window]);
  const keep = heldMinSize(target, space);
  const along = row ? rect.w : rect.h;
  const needAlong = row ? need.w : need.h;
  const keepAlong = row ? keep.w : keep.h;
  const across = row ? rect.h : rect.w;
  if (needAlong + space.gap + keepAlong > along || across < Math.max(row ? need.h : need.w, row ? keep.h : keep.w)) return null;
  const share = Math.min(along - space.gap - keepAlong, Math.max(needAlong, Math.floor((along - space.gap) * SPLIT_SHARE)));
  return wrapSplit(target, singleGroup(id, window), edge, ratioForLead(leads ? share : along - space.gap - share, along, space.gap));
}

export function splitAtPath(rest: DockPlacement, path: SplitPath, rect: Rect, window: WindowId, edge: Edge, space: DockSpace): SplitResult {
  const px = wholePixels(space);
  const target = nodeAt(rest.root, path);
  if (!target) return { ok: true, dock: rest };
  const id = newGroupId(rest.root);
  const split = splitBeside(target, rect, window, edge, id, px);
  if (split) return { ok: true, dock: { ...rest, root: replaceAt(rest.root, path, split) } };
  const candidate = replaceAt(rest.root, path, wrapSplit(target, singleGroup(id, window), edge, SPLIT_SHARE));
  const min = dockMinSize(candidate, px);
  if (min.w > px.area.w || min.h > px.area.h) {
    return { ok: false, reason: "too-small", shortage: { w: Math.max(0, min.w - px.area.w), h: Math.max(0, min.h - px.area.h) } };
  }
  return { ok: true, dock: drawDock({ ...rest, root: candidate }, px).dock };
}

export function splitGroup(dock: DockPlacement, window: WindowId, groupId: string, edge: Edge, space: DockSpace): SplitResult {
  const px = wholePixels(space);
  const rest = withoutWindow(dock, window);
  const box = rest && layoutDock(rest.root, px.area, px.gap).groups.find((candidate) => candidate.group.id === groupId);
  const path = rest && box ? pathOfGroup(rest.root, groupId) : null;
  if (!rest || !box || !path) return { ok: true, dock };
  return splitAtPath(rest, path, box.rect, window, edge, px);
}

export function splitArea(dock: DockPlacement, window: WindowId, edge: Edge, space: DockSpace): SplitResult {
  const px = wholePixels(space);
  const rest = withoutWindow(dock, window);
  if (!rest) return { ok: true, dock };
  return splitAtPath(rest, [], { x: 0, y: 0, ...px.area }, window, edge, px);
}

export function placeBeside(dock: DockPlacement, window: WindowId, beside: WindowId, space: DockSpace): DockPlacement {
  const px = wholePixels(space);
  const box = layoutDock(dock.root, px.area, px.gap).groups.find(({ group }) => group.tabs.includes(beside));
  if (!box) return dock;
  const split = splitGroup(dock, window, box.group.id, box.rect.w > box.rect.h ? "right" : "bottom", space);
  return split.ok ? split.dock : putTab(dock, window, box.group.id);
}
