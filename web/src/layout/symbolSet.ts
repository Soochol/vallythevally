import { LINK_COLORS } from "../api/linkColors";
import type { LinkColor } from "../api/generated/LinkColor";
import { CASCADE_STEP, rectsForArea } from "./canvas/arrange";
import { boundingRect, overlaps, toRatio, WINDOW_GAP, type Area } from "./canvas/geometry";
import { fillVacancy } from "./canvas/vacancy";
import { newFloatId } from "./dock/floats";
import { listGroups, nodeAt, pruneGroups, replaceAt, type SplitPath } from "./dock/tree";
import { duplicateRefusal, type DuplicateRefusal } from "./duplicate";
import { isListWindowKind, kindSpec, type WindowId, type WindowRef } from "./kinds";
import { MAX_DOCK_DEPTH, type CanvasPlacement, type DockFloat, type DockNode, type DockPlacement, type Rect, type TuckedWindow } from "./placement";
import { visibleWindows } from "./tucked";

export type LinkedWindow = WindowRef & { link: LinkColor | null };
export type SetSide = "left" | "bottom";
export type SetCopies = ReadonlyMap<WindowId, WindowId>;
export type SetRefusal = DuplicateRefusal | { kind: "no-free-link" };
export type SetPlan = { kind: "planned"; link: LinkColor } | { kind: "refused"; reason: SetRefusal };
export type SetCopyRegions = { added: Rect; kept: Rect };
export type DockSetCopy = { kind: "copied"; dock: DockPlacement } | { kind: "refused"; reason: "too-deep" };

type ShownWindows = { windows: readonly LinkedWindow[]; tucked: readonly TuckedWindow[] | undefined; area: Area };
export type SetCopyInput = ShownWindows & { copies: SetCopies; side: SetSide };
export type SetCloseInput = ShownWindows & { closed: ReadonlySet<WindowId> };

const followsSymbol = (window: LinkedWindow): boolean => kindSpec(window.kind).link === "follows";

export function symbolSetOf(windows: readonly LinkedWindow[], member: WindowId, tucked: readonly TuckedWindow[] | undefined): WindowId[] {
  const source = windows.find((window) => window.id === member);
  if (!source || !followsSymbol(source)) return [];
  if (source.link === null) return [source.id];
  return visibleWindows(windows, { tucked })
    .filter((window) => followsSymbol(window) && window.link === source.link)
    .map(({ id }) => id);
}

export function planSetCopy(windows: readonly LinkedWindow[], members: readonly WindowId[]): SetPlan {
  const grown = [...windows];
  for (const member of members) {
    const source = windows.find((window) => window.id === member);
    if (!source) continue;
    const reason = duplicateRefusal(grown, source);
    if (reason) return { kind: "refused", reason };
    grown.push(source);
  }
  const link = LINK_COLORS.find((color) => windows.every((window) => window.link !== color));
  return link ? { kind: "planned", link } : { kind: "refused", reason: { kind: "no-free-link" } };
}

function setCount(shown: readonly LinkedWindow[]): number {
  return Math.max(1, new Set(shown.filter(followsSymbol).map(({ link }) => link)).size);
}

const rectsOf = (windows: readonly WindowRef[], rects: ReadonlyMap<WindowId, Rect>): Rect[] =>
  windows.flatMap(({ id }) => {
    const rect = rects.get(id);
    return rect ? [rect] : [];
  });

function boundsOf(rects: readonly Rect[]): Rect | null {
  const [first, ...rest] = rects;
  return first ? boundingRect([first, ...rest]) : null;
}

export function setRegion(shown: readonly WindowRef[], rects: ReadonlyMap<WindowId, Rect>): Rect | null {
  const region = boundsOf(rectsOf(shown.filter(({ kind }) => !isListWindowKind(kind)), rects));
  if (!region) return null;
  const crossed = rectsOf(shown.filter(({ kind }) => isListWindowKind(kind)), rects).some((rect) => overlaps(rect, region));
  return crossed ? boundsOf(rectsOf(shown, rects)) : region;
}

export function setCopyRegions(region: Rect, shown: readonly LinkedWindow[], side: SetSide): SetCopyRegions {
  const parts = setCount(shown) + 1;
  if (side === "left") {
    const w = (region.w + WINDOW_GAP) / parts - WINDOW_GAP;
    return { added: { ...region, w }, kept: { ...region, x: region.x + w + WINDOW_GAP, w: region.w - w - WINDOW_GAP } };
  }
  const h = (region.h + WINDOW_GAP) / parts - WINDOW_GAP;
  return { added: { ...region, y: region.y + region.h - h, h }, kept: { ...region, h: region.h - h - WINDOW_GAP } };
}

function remap(rect: Rect, from: Rect, to: Rect): Rect {
  const along = (start: number, size: number, fromStart: number, fromSize: number, toStart: number, toSize: number) => {
    const map = (value: number) => toStart + ((value - fromStart) / (fromSize + WINDOW_GAP)) * (toSize + WINDOW_GAP);
    const mapped = map(start);
    const room = map(start + size + WINDOW_GAP) - mapped;
    return { start: mapped, size: room - Math.min(WINDOW_GAP, room / 2) };
  };
  const x = along(rect.x, rect.w, from.x, from.w, to.x, to.w);
  const y = along(rect.y, rect.h, from.y, from.h, to.y, to.h);
  return { x: x.start, y: y.start, w: x.size, h: y.size };
}

function drawnRects(canvas: CanvasPlacement, shown: readonly WindowRef[], area: Area): Map<WindowId, Rect> {
  const drawn = rectsForArea(canvas, shown, area);
  return new Map(shown.flatMap(({ id }) => (drawn[id] ? [[id, drawn[id]] as const] : [])));
}

const ratios = (rects: ReadonlyMap<WindowId, Rect>, area: Area): Record<WindowId, Rect> =>
  Object.fromEntries([...rects].map(([id, rect]) => [id, toRatio(rect, area)]));

export function copySetOnCanvas(canvas: CanvasPlacement, { windows, tucked, copies, side, area }: SetCopyInput): CanvasPlacement {
  const shown = visibleWindows(windows, { tucked });
  const rects = drawnRects(canvas, shown, area);
  const region = setRegion(shown, rects);
  const sources = [...rects].filter(([id]) => copies.has(id));
  const set = boundsOf(sources.map(([, rect]) => rect));
  if (!region || !set) return canvas;
  const { added, kept } = setCopyRegions(region, shown, side);
  const squeezed = new Map([...rects].filter(([, rect]) => overlaps(rect, region)).map(([id, rect]) => [id, remap(rect, region, kept)]));
  const copied = new Map(sources.map(([id, rect]) => [copies.get(id)!, remap(rect, set, added)]));
  const pinned = new Set(canvas.alwaysOnTop ?? []);
  const normal = canvas.order.filter((id) => !pinned.has(id));
  const top = canvas.order.filter((id) => pinned.has(id));
  for (const id of canvas.order) {
    const copy = copies.get(id);
    if (copy) (pinned.has(id) ? top : normal).push(copy);
  }
  const next: CanvasPlacement = { rects: { ...canvas.rects, ...ratios(squeezed, area), ...ratios(copied, area) }, order: [...normal, ...top] };
  return top.length > 0 ? { ...next, alwaysOnTop: top } : next;
}

function holdsAll(node: DockNode, tabs: ReadonlySet<WindowId>): boolean {
  const inside = new Set(listGroups(node).flatMap((group) => group.tabs));
  return [...tabs].every((tab) => inside.has(tab));
}

function smallestBranch(node: DockNode, tabs: ReadonlySet<WindowId>): SplitPath {
  if (node.kind === "group") return [];
  for (const branch of ["first", "second"] as const) {
    if (holdsAll(node[branch], tabs)) return [branch, ...smallestBranch(node[branch], tabs)];
  }
  return [];
}

const splitDepth = (node: DockNode): number => (node.kind === "group" ? 0 : 1 + Math.max(splitDepth(node.first), splitDepth(node.second)));

function copiedTabs(holder: { tabs: WindowId[]; active: WindowId }, copies: SetCopies): { tabs: WindowId[]; active: WindowId } | null {
  const tabs = holder.tabs.flatMap((tab) => copies.get(tab) ?? []);
  const [first] = tabs;
  return first ? { tabs, active: copies.get(holder.active) ?? first } : null;
}

export function copySetInDock(dock: DockPlacement, { windows, tucked, copies, side, area }: SetCopyInput): DockSetCopy {
  const shown = visibleWindows(windows, { tucked });
  const docked = new Set(listGroups(dock.root).flatMap((group) => group.tabs));
  const anchors = new Set(shown.filter(({ id, kind }) => docked.has(id) && (!isListWindowKind(kind) || copies.has(id))).map(({ id }) => id));
  const path = smallestBranch(dock.root, anchors);
  const source = nodeAt(dock.root, path)!;
  const usedGroups = new Set(listGroups(dock.root).map((group) => group.id));
  let groupNumber = 1;
  const branch = pruneGroups(source, (group) => {
    const copied = copiedTabs(group, copies);
    if (!copied) return null;
    while (usedGroups.has(`g${groupNumber}`)) groupNumber += 1;
    const id = `g${groupNumber}`;
    usedGroups.add(id);
    return { kind: "group", id, ...copied };
  });
  const share = 1 / (setCount(shown) + 1);
  const root = !branch
    ? dock.root
    : replaceAt(dock.root, path, side === "left"
        ? { kind: "split", dir: "row", ratio: share, first: branch, second: source }
        : { kind: "split", dir: "column", ratio: 1 - share, first: source, second: branch });
  if (splitDepth(root) > MAX_DOCK_DEPTH) return { kind: "refused", reason: "too-deep" };
  const floats: DockFloat[] = [...dock.floats];
  for (const float of dock.floats) {
    const copied = copiedTabs(float, copies);
    if (!copied) continue;
    const rect = { ...float.rect, x: float.rect.x + CASCADE_STEP / area.w, y: float.rect.y + CASCADE_STEP / area.h };
    floats.push({ id: newFloatId(floats), ...copied, rect });
  }
  return { kind: "copied", dock: { root, floats } };
}

function withoutWindows(canvas: CanvasPlacement, closed: ReadonlySet<WindowId>): CanvasPlacement {
  const rects = Object.fromEntries((Object.entries(canvas.rects) as [WindowId, Rect][]).filter(([id]) => !closed.has(id)));
  const order = canvas.order.filter((id) => !closed.has(id));
  const top = (canvas.alwaysOnTop ?? []).filter((id) => !closed.has(id));
  return top.length > 0 ? { rects, order, alwaysOnTop: top } : { rects, order };
}

const within = (rect: Rect, outer: Rect): boolean =>
  rect.x >= outer.x - 1 && rect.y >= outer.y - 1 && rect.x + rect.w <= outer.x + outer.w + 1 && rect.y + rect.h <= outer.y + outer.h + 1;

function fillHoles(rects: Map<WindowId, Rect>, holes: readonly Rect[]): void {
  let pending = holes;
  let progressed = true;
  while (progressed) {
    progressed = false;
    pending = pending.filter((hole) => {
      const grown = fillVacancy(hole, rects);
      if (!grown) return true;
      grown.forEach((rect, id) => rects.set(id, rect));
      progressed = true;
      return false;
    });
  }
}

export function closeSetOnCanvas(canvas: CanvasPlacement, { windows, tucked, closed, area }: SetCloseInput): CanvasPlacement {
  const shown = visibleWindows(windows, { tucked });
  const before = drawnRects(canvas, shown, area);
  const next = withoutWindows(canvas, closed);
  const region = setRegion(shown, before);
  if (!region) return next;
  const after = new Map([...before].filter(([id]) => !closed.has(id)));
  const stretched = [...after].filter(([, rect]) => overlaps(rect, region));
  const from = boundsOf(stretched.map(([, rect]) => rect));
  if (from) stretched.forEach(([id, rect]) => after.set(id, remap(rect, from, region)));
  const holes = [...before].flatMap(([id, rect]) => {
    if (!closed.has(id)) return [];
    if (!from || !overlaps(rect, region)) return [rect];
    const hole = remap(rect, from, region);
    return within(hole, region) ? [hole] : [];
  });
  fillHoles(after, holes);
  const moved = new Map([...after].filter(([id, rect]) => {
    const was = before.get(id)!;
    return [rect.x - was.x, rect.y - was.y, rect.w - was.w, rect.h - was.h].some((difference) => Math.abs(difference) > 1e-6);
  }));
  return moved.size > 0 ? { ...next, rects: { ...next.rects, ...ratios(moved, area) } } : next;
}
