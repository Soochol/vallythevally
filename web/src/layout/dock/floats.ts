import { placeNewWindow } from "../canvas/arrange";
import { drawRatioRect, effectiveMinWindowSize, keepHeadInArea, toRatio, type Area, type Size } from "../canvas/geometry";
import { floatHeadHeight, tabLineHeight, type WindowId, type WindowRef } from "../kinds";
import { nextFloatId, type DockFloat, type DockPlacement, type Rect, type TuckedWindow } from "../placement";
import { defaultDock, fitDock, promoteFirstFloat, type WindowList } from "./fit";
import { layoutDock, type DockSpace } from "./geometry";
import { findGroup, groupOfWindow, listGroups, newGroupId, putTab, reorderTabIn, selectTab, singleGroup, withoutTabFrom, withoutWindow, withTabIn } from "./tree";

export type DockOrigins = ReadonlyMap<WindowId, string>;
export const LAST_DOCKED_NOTICE = "마지막으로 도킹된 창은 띄울 수 없습니다";

export const findFloat = (dock: DockPlacement, id: string): DockFloat | null =>
  dock.floats.find((float) => float.id === id) ?? null;

export const floatOfWindow = (dock: DockPlacement, window: WindowId): DockFloat | null =>
  dock.floats.find((float) => float.tabs.includes(window)) ?? null;

export const isFloating = (dock: DockPlacement, window: WindowId): boolean =>
  floatOfWindow(dock, window) !== null;

export function newFloatId(floats: readonly DockFloat[]): string {
  return nextFloatId(new Set(floats.map((float) => float.id)));
}

export function floatMinSize(float: DockFloat, windows: readonly WindowRef[], area: Area): Size {
  let w = 0;
  let h = 0;
  for (const tab of float.tabs) {
    const ref = windows.find((candidate) => candidate.id === tab);
    if (!ref) continue;
    const min = effectiveMinWindowSize(ref.kind, area, ref.ladderDensity, ref.minWidth);
    if (min.w > w) w = min.w;
    const tabbedHeight = float.tabs.length > 1 ? Math.min(min.h + tabLineHeight(ref.kind), Math.max(min.h, area.h)) : min.h;
    if (tabbedHeight > h) h = tabbedHeight;
    if (ref.outerMin) {
      w = Math.max(w, Math.min(ref.outerMin.w, area.w));
      h = Math.max(h, Math.min(ref.outerMin.h, area.h));
    }
  }
  return { w, h };
}

export const canDetach = (dock: DockPlacement, window: WindowId): boolean => !!groupOfWindow(dock.root, window) && listGroups(dock.root).reduce((count, group) => count + group.tabs.length, 0) > 1;

function appendFloat(dock: DockPlacement, window: WindowId, rect: Rect): DockPlacement {
  const rest = withoutWindow(dock, window);
  return rest ? { ...rest, floats: [...rest.floats, { id: newFloatId(rest.floats), tabs: [window], active: window, rect }] } : dock;
}

export function detachWindow(dock: DockPlacement, window: WindowId, rect: Rect): DockPlacement {
  return canDetach(dock, window) ? appendFloat(dock, window, rect) : dock;
}

export function detachFloatTab(dock: DockPlacement, window: WindowId, rect: Rect): DockPlacement {
  const source = floatOfWindow(dock, window);
  return source && source.tabs.length > 1 ? appendFloat(dock, window, rect) : dock;
}

export function putTabInFloat(dock: DockPlacement, window: WindowId, floatId: string, at?: number): DockPlacement {
  const target = findFloat(dock, floatId);
  if (!target) return dock;
  if (groupOfWindow(dock.root, window) && !canDetach(dock, window)) return dock;
  if (target.tabs.includes(window)) {
    const updated = reorderTabIn(target, window, at);
    if (updated === target) return dock;
    return frontFloat({ ...dock, floats: dock.floats.map((float) => (float.id === floatId ? updated : float)) }, floatId);
  }
  const rest = withoutWindow(dock, window);
  if (!rest) return dock;
  const dest = findFloat(rest, floatId);
  if (!dest) return dock;
  const updated = withTabIn(dest, window, at);
  return { ...rest, floats: [...rest.floats.filter((float) => float.id !== floatId), updated] };
}

export function moveFloat(dock: DockPlacement, floatId: string, rect: Rect): DockPlacement {
  const float = findFloat(dock, floatId);
  if (!float || (float.rect.x === rect.x && float.rect.y === rect.y && float.rect.w === rect.w && float.rect.h === rect.h)) return dock;
  return { ...dock, floats: dock.floats.map((item) => (item.id === floatId ? { ...item, rect } : item)) };
}

export function frontFloat(dock: DockPlacement, floatId: string): DockPlacement {
  const float = findFloat(dock, floatId);
  return !float || dock.floats.at(-1) === float ? dock : { ...dock, floats: [...dock.floats.filter((item) => item.id !== floatId), float] };
}

export function attachFloat(dock: DockPlacement, floatId: string, origins: DockOrigins, windows: WindowList, tucked: readonly TuckedWindow[] = []): DockPlacement {
  const float = findFloat(dock, floatId);
  if (!float) return dock;
  const hidden = new Set(tucked.map(({ window }) => window));
  const staying = float.tabs.filter((tab) => hidden.has(tab));
  const moving = float.tabs.filter((tab) => !hidden.has(tab));
  const [left] = staying;
  const [first] = moving;
  if (!first) return dock;
  let current: DockPlacement = { ...dock, floats: dock.floats.flatMap((item) => (item.id !== floatId ? [item] : left ? [{ ...item, tabs: staying, active: left }] : [])) };
  const fallback: WindowId[] = [];
  for (const tab of moving) {
    const origin = origins.get(tab);
    if (origin && findGroup(current.root, origin)) current = putTab(current, tab, origin);
    else fallback.push(tab);
  }
  if (fallback.length > 0) {
    current = fitDock(current, windows);
    for (const tab of fallback) current = selectTab(current, tab);
  }
  return selectTab(current, moving.includes(float.active) ? float.active : first);
}

export function reconcileOrigins(before: DockPlacement | null, next: DockPlacement | null, origins: DockOrigins): DockOrigins {
  const kept = new Map<WindowId, string>();
  if (!next) return kept;
  for (const float of next.floats) {
    for (const window of float.tabs) {
      const origin = origins.get(window) ?? (before && !isFloating(before, window) ? groupOfWindow(before.root, window)?.id : undefined);
      if (origin && findGroup(next.root, origin)) kept.set(window, origin);
    }
  }
  return kept;
}

export function floatRects(dock: DockPlacement, windows: readonly WindowRef[], area: Area): Record<string, Rect> {
  const drawn = new Map<string, Rect>();
  for (const float of dock.floats) {
    const rect = drawRatioRect(float.rect, floatMinSize(float, windows, area), area);
    drawn.set(float.id, { ...rect, y: Math.min(rect.y, Math.max(0, area.h - floatHeadHeight(float.tabs.length))) });
  }
  return Object.fromEntries(drawn);
}

export function detachedRect(dock: DockPlacement, window: WindowId, space: DockSpace, area: Area, point?: { x: number; y: number }): Rect | null {
  const ref = space.windows.find((ref) => ref.id === window);
  if (!ref) return null;
  const boxes = floatRects(dock, space.windows, area);
  const base = placeNewWindow(ref.kind, Object.values(boxes), area, ref.ladderDensity, ref.minWidth);
  const sourceFloat = floatOfWindow(dock, window);
  const sourceRect = sourceFloat
    ? boxes[sourceFloat.id]
    : layoutDock(dock.root, space.area, space.gap).groups.find(({ group }) => group.tabs.includes(window))?.rect;
  const position = point ? { x: point.x - 80, y: point.y - 14 } : { x: (sourceRect?.x ?? base.x) + 24, y: (sourceRect?.y ?? base.y) + 24 };
  return toRatio(keepHeadInArea({ ...base, ...position }, area), area);
}

export function closeDockWindow(dock: DockPlacement, window: WindowId, windows: WindowList): DockPlacement {
  const rest = withoutWindow(dock, window);
  if (rest) return fitDock(rest, windows);
  const remaining = dock.floats.flatMap((float) => {
    const next = withoutTabFrom(float, window);
    return next ? [next] : [];
  });
  const promotion = promoteFirstFloat(remaining);
  if (!promotion) return defaultDock(windows);
  return fitDock({ root: singleGroup(newGroupId(dock.root), promotion.promoted), floats: promotion.rest }, windows);
}
