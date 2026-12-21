import { placeNewWindow } from "../canvas/arrange";
import { clamp, effectiveMinWindowSize, keepHeadInArea, toPx, toRatio, type Area, type Size } from "../canvas/geometry";
import type { WindowId, WindowRef } from "../kinds";
import type { DockFloat, DockPlacement, Rect } from "../placement";
import { defaultDock, fitDock, type WindowList } from "./fit";
import { layoutDock, type DockSpace } from "./geometry";
import { findGroup, groupOfWindow, listGroups, newGroupId, putTab, selectTab, singleGroup, withoutTabFrom, withoutWindow, withTabIn } from "./tree";

export type DockOrigins = ReadonlyMap<WindowId, string>;
export const LAST_DOCKED_NOTICE = "마지막으로 도킹된 창은 띄울 수 없습니다";

export const findFloat = (dock: DockPlacement, id: string): DockFloat | null =>
  dock.floats.find((float) => float.id === id) ?? null;

export const floatOfWindow = (dock: DockPlacement, window: WindowId): DockFloat | null =>
  dock.floats.find((float) => float.tabs.includes(window)) ?? null;

export const isFloating = (dock: DockPlacement, window: WindowId): boolean =>
  floatOfWindow(dock, window) !== null;

export function newFloatId(floats: readonly DockFloat[]): string {
  const used = new Set(floats.map((float) => float.id));
  let n = 1;
  while (used.has(`f${n}`)) n += 1;
  return `f${n}`;
}

export function floatMinSize(float: DockFloat, windows: readonly WindowRef[], area: Area): Size {
  let w = 0;
  let h = 0;
  for (const tab of float.tabs) {
    const ref = windows.find((candidate) => candidate.id === tab);
    if (!ref) continue;
    const min = effectiveMinWindowSize(ref.kind, area, ref.ladderDensity);
    if (min.w > w) w = min.w;
    if (min.h > h) h = min.h;
  }
  return { w, h };
}

export const canDetach = (dock: DockPlacement, window: WindowId): boolean => !!groupOfWindow(dock.root, window) && listGroups(dock.root).reduce((count, group) => count + group.tabs.length, 0) > 1;

export function detachWindow(dock: DockPlacement, window: WindowId, rect: Rect): DockPlacement {
  if (!canDetach(dock, window)) return dock;
  const rest = withoutWindow(dock, window);
  return rest ? { ...rest, floats: [...rest.floats, { id: newFloatId(rest.floats), tabs: [window], active: window, rect }] } : dock;
}

export function detachFloatTab(dock: DockPlacement, window: WindowId, rect: Rect): DockPlacement {
  const source = floatOfWindow(dock, window);
  if (!source || source.tabs.length <= 1) return dock;
  const rest = withoutWindow(dock, window);
  return rest ? { ...rest, floats: [...rest.floats, { id: newFloatId(rest.floats), tabs: [window], active: window, rect }] } : dock;
}

export function putTabInFloat(dock: DockPlacement, window: WindowId, floatId: string, at?: number): DockPlacement {
  const target = findFloat(dock, floatId);
  if (!target) return dock;
  if (groupOfWindow(dock.root, window) && !canDetach(dock, window)) return dock;
  if (target.tabs.includes(window)) {
    const restTabs = target.tabs.filter((tab) => tab !== window);
    const index = Math.max(0, Math.min(at ?? restTabs.length, restTabs.length));
    const tabs = [...restTabs.slice(0, index), window, ...restTabs.slice(index)];
    const sameOrder = tabs.every((tab, i) => tab === target.tabs[i]);
    if (sameOrder && target.active === window) return dock;
    const updated: DockFloat = { ...target, tabs, active: window };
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

export function attachFloat(dock: DockPlacement, floatId: string, origins: DockOrigins, windows: WindowList): DockPlacement {
  const float = findFloat(dock, floatId);
  if (!float) return dock;
  let current: DockPlacement = { ...dock, floats: dock.floats.filter((item) => item.id !== floatId) };
  const fallback: WindowId[] = [];
  for (const tab of float.tabs) {
    const origin = origins.get(tab);
    if (origin && findGroup(current.root, origin)) current = putTab(current, tab, origin);
    else fallback.push(tab);
  }
  if (fallback.length > 0) {
    current = fitDock(current, windows);
    for (const tab of fallback) current = selectTab(current, tab);
  }
  return selectTab(current, float.active);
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
    const px = toPx(float.rect, area);
    const min = floatMinSize(float, windows, area);
    const w = Math.max(px.w, min.w);
    const h = Math.max(px.h, min.h);
    const grown = w === px.w && h === px.h
      ? px
      : { x: clamp(px.x, Math.min(px.x, 0), area.w - w), y: clamp(px.y, Math.min(px.y, 0), area.h - h), w, h };
    drawn.set(float.id, keepHeadInArea(grown, area));
  }
  return Object.fromEntries(drawn);
}

export function detachedRect(dock: DockPlacement, window: WindowId, space: DockSpace, area: Area, point?: { x: number; y: number }): Rect | null {
  const ref = space.windows.find((ref) => ref.id === window);
  if (!ref) return null;
  const boxes = floatRects(dock, space.windows, area);
  const base = placeNewWindow(ref.kind, Object.values(boxes), area, ref.ladderDensity);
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
  const [promoted, ...restFloats] = remaining;
  if (!promoted) return defaultDock(windows);
  const leftover = withoutTabFrom(promoted, promoted.active);
  const floats = leftover ? [leftover, ...restFloats] : restFloats;
  return fitDock({ root: singleGroup(newGroupId(dock.root), promoted.active), floats }, windows);
}
