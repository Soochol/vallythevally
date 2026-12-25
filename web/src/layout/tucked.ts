import { bringToFront, rectsForArea } from "./canvas/arrange";
import { toRatio, type Area } from "./canvas/geometry";
import { fillVacancy } from "./canvas/vacancy";
import { frontFloat, floatOfWindow } from "./dock/floats";
import { listGroups, selectTab, withoutWindow } from "./dock/tree";
import type { WindowId, WindowIdentity, WindowRef } from "./kinds";
import type { LayoutMode } from "./modes";
import type { CanvasPlacement, DockPlacement, FilledNeighbour, Placement, Rect, TuckedWindow } from "./placement";

export type TuckRefusal = "last-visible" | "last-docked";
export type CanvasTuckRoom = { windows: readonly WindowRef[]; area: Area };

type Rects = CanvasPlacement["rects"];

const SAME_RATIO = 1e-9;

const hiddenIds = (tucked: readonly TuckedWindow[] | undefined): Set<WindowId> => new Set((tucked ?? []).map(({ window }) => window));

export const isTucked = (placement: { readonly tucked?: readonly TuckedWindow[] | undefined }, window: WindowId): boolean => hiddenIds(placement.tucked).has(window);

export function visibleWindows<Window extends { id: WindowId }>(windows: readonly Window[], placement: { readonly tucked?: readonly TuckedWindow[] | undefined }): Window[] {
  const hidden = hiddenIds(placement.tucked);
  return windows.filter(({ id }) => !hidden.has(id));
}

export function visibleDock(dock: DockPlacement, tucked: readonly TuckedWindow[] | undefined): DockPlacement {
  return (tucked ?? []).reduce((current, { window }) => withoutWindow(current, window) ?? current, dock);
}

function withTucked(placement: Placement, tucked: TuckedWindow[]): Placement {
  const { tucked: _replaced, ...rest } = placement;
  return tucked.length > 0 ? { ...rest, tucked } : rest;
}

const rootTabs = (dock: DockPlacement): WindowId[] => listGroups(dock.root).flatMap((group) => group.tabs);

export function tuckRefusal(placement: Placement, windows: readonly WindowIdentity[], window: WindowId, mode: LayoutMode): TuckRefusal | null {
  const hidden = hiddenIds(placement.tucked).add(window);
  if (windows.every(({ id }) => hidden.has(id))) return "last-visible";
  if (mode !== "dock" || !placement.dock) return null;
  const docked = rootTabs(placement.dock);
  return docked.includes(window) && docked.every((tab) => hidden.has(tab)) ? "last-docked" : null;
}

const sameRect = (a: Rect | undefined, b: Rect): boolean =>
  a !== undefined && [a.x - b.x, a.y - b.y, a.w - b.w, a.h - b.h].every((difference) => Math.abs(difference) <= SAME_RATIO);

const untouched = ({ filled }: TuckedWindow, rects: Rects): boolean => filled.every(({ window, after }) => sameRect(rects[window], after));

const reverted = ({ filled }: TuckedWindow, rects: Rects): Rects =>
  filled.length > 0 ? { ...rects, ...Object.fromEntries(filled.map(({ window, before }) => [window, before])) } : rects;

function fillPlaceOf(rects: Rects, window: WindowId, hidden: ReadonlySet<WindowId>, { windows, area }: CanvasTuckRoom): { rects: Rects; filled: FilledNeighbour[] } {
  const drawn = rectsForArea({ rects, order: [] }, windows, area);
  const vacated = drawn[window];
  const others = new Map(windows.flatMap(({ id }) => (!hidden.has(id) && drawn[id] ? [[id, drawn[id]] as const] : [])));
  const grown = vacated ? fillVacancy(vacated, others) : null;
  const filled = [...(grown ?? [])].map(([id, rect]) => ({ window: id, before: rects[id]!, after: toRatio(rect, area) }));
  return { rects: filled.length > 0 ? { ...rects, ...Object.fromEntries(filled.map((each) => [each.window, each.after])) } : rects, filled };
}

export function tuckOnCanvas(placement: Placement, window: WindowId, room: CanvasTuckRoom): Placement {
  const { canvas } = placement;
  const tucked = placement.tucked ?? [];
  const hidden = hiddenIds(tucked);
  if (!canvas || hidden.has(window) || tuckRefusal(placement, room.windows, window, "canvas")) return placement;
  const { rects, filled } = fillPlaceOf(canvas.rects, window, hidden.add(window), room);
  return withTucked({ ...placement, canvas: { ...canvas, rects } }, [...tucked, { window, filled }]);
}

export function tuckInDock(placement: Placement, window: WindowId, windows: readonly WindowIdentity[]): Placement {
  const tucked = placement.tucked ?? [];
  if (hiddenIds(tucked).has(window) || tuckRefusal(placement, windows, window, "dock")) return placement;
  return withTucked(placement, [...tucked, { window, filled: [] }]);
}

function rewindOnCanvas(rects: Rects, tucked: readonly TuckedWindow[], at: number, room: CanvasTuckRoom): { rects: Rects; tucked: TuckedWindow[] } {
  const earlier = tucked.slice(0, at);
  const target = tucked[at]!;
  const later = tucked.slice(at + 1);
  let rewound = rects;
  let replayFrom = later.length;
  while (replayFrom > 0 && untouched(later[replayFrom - 1]!, rewound)) rewound = reverted(later[--replayFrom]!, rewound);
  if (!untouched(target, rewound)) return { rects, tucked: [...earlier, ...later] };
  rewound = reverted(target, rewound);
  const kept = later.slice(0, replayFrom);
  const hidden = hiddenIds([...earlier, ...kept]);
  const replayed = later.slice(replayFrom).map((entry) => {
    hidden.add(entry.window);
    if (entry.filled.length === 0) return entry;
    const redone = fillPlaceOf(rewound, entry.window, hidden, room);
    rewound = redone.rects;
    return { window: entry.window, filled: redone.filled };
  });
  return { rects: rewound, tucked: [...earlier, ...kept, ...replayed] };
}

function showInDock(dock: DockPlacement, window: WindowId): DockPlacement {
  const selected = selectTab(dock, window);
  const float = floatOfWindow(selected, window);
  return float ? frontFloat(selected, float.id) : selected;
}

export function untuck(placement: Placement, window: WindowId, room: CanvasTuckRoom): Placement {
  const tucked = placement.tucked ?? [];
  const at = tucked.findIndex((entry) => entry.window === window);
  if (at < 0) return placement;
  const dock = placement.dock && showInDock(placement.dock, window);
  const { canvas } = placement;
  if (!canvas) return withTucked({ ...placement, dock }, tucked.filter((_, index) => index !== at));
  const rewound = rewindOnCanvas(canvas.rects, tucked, at, room);
  const restored = rewound.rects === canvas.rects ? canvas : { ...canvas, rects: rewound.rects };
  return withTucked({ ...placement, dock, canvas: bringToFront(restored, window) }, rewound.tucked);
}

function forgetClosed(tucked: readonly TuckedWindow[], windows: readonly WindowIdentity[]): TuckedWindow[] {
  const open = new Set(windows.map(({ id }) => id));
  const seen = new Set<WindowId>();
  return tucked.flatMap((entry) => {
    if (!open.has(entry.window) || seen.has(entry.window)) return [];
    seen.add(entry.window);
    const filled = entry.filled.filter(({ window }) => open.has(window) && window !== entry.window);
    return [filled.length === entry.filled.length ? entry : { ...entry, filled }];
  });
}

export function fitTucked(placement: Placement, windows: readonly WindowIdentity[], mode: LayoutMode): Placement {
  if (!placement.tucked) return placement;
  let tucked = forgetClosed(placement.tucked, windows);
  let rects = placement.canvas?.rects;
  const docked = mode === "dock" && placement.dock ? rootTabs(placement.dock) : [];
  const bringBack = (matches: (window: WindowId) => boolean) => {
    const back = tucked.findLast((entry) => matches(entry.window));
    if (!back) return;
    if (rects && untouched(back, rects)) rects = reverted(back, rects);
    tucked = tucked.filter((entry) => entry !== back);
  };
  if (windows.every(({ id }) => hiddenIds(tucked).has(id))) bringBack(() => true);
  if (docked.length > 0 && docked.every((tab) => hiddenIds(tucked).has(tab))) bringBack((window) => docked.includes(window));
  const unchanged = tucked.length === placement.tucked.length && tucked.every((entry, index) => entry === placement.tucked![index]);
  if (unchanged) return placement;
  const canvas = placement.canvas && rects && rects !== placement.canvas.rects ? { ...placement.canvas, rects } : placement.canvas;
  return withTucked({ ...placement, canvas }, tucked);
}
