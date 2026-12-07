import type { Density } from "../../persist/density";
import type { WindowId, WindowKind, WindowRef } from "../kinds";
import type { CanvasPlacement, Rect } from "../placement";
import { clamp, keepHeadInArea, minWindowSize, toPx, toRatio, WINDOW_GAP, type Area, type Size } from "./geometry";

export const CASCADE_STEP = 24;
export const SIDE_COLUMN_WIDTH = 300;

export const DEFAULT_WINDOW_SIZE: Readonly<Record<WindowKind, Size>> = Object.freeze({
  chart: { w: 640, h: 420 },
  watchlist: { w: 320, h: 400 },
  screener: { w: 320, h: 400 },
  indicators: { w: 320, h: 400 },
  trades: { w: 300, h: 400 },
  book: { w: 320, h: 580 },
  program: { w: 300, h: 400 },
  brokers: { w: 420, h: 420 },
  order: { w: 440, h: 660 },
  ranking: { w: 460, h: 520 },
  premarket: { w: 740, h: 480 },
  scanner: { w: 440, h: 460 },
  themes: { w: 440, h: 480 },
  tape_matrix: { w: 720, h: 500 },
  whale: { w: 480, h: 480 },
  similar: { w: 420, h: 520 },
  index_intraday: { w: 480, h: 280 },
  investors: { w: 640, h: 480 },
  portfolio: { w: 720, h: 520 },
});

const sameSpot = (a: Rect, b: Rect): boolean => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

export function placeNewWindow(kind: WindowKind, others: readonly Rect[], area: Area, density: Density = "normal"): Rect {
  const min = minWindowSize(kind, density);
  const wanted = DEFAULT_WINDOW_SIZE[kind];
  const w = Math.max(min.w, Math.min(wanted.w, area.w));
  const h = Math.max(min.h, Math.min(wanted.h, area.h));
  let rect = keepHeadInArea({ x: (area.w - w) / 2, y: (area.h - h) / 2, w, h }, area);
  for (let step = 0; step < others.length && others.some((other) => sameSpot(other, rect)); step++) {
    rect = keepHeadInArea({ ...rect, x: rect.x + CASCADE_STEP, y: rect.y + CASCADE_STEP }, area);
  }
  return rect;
}

type Column = { windows: WindowRef[]; minHeight: number };

function packColumns(windows: readonly WindowRef[], height: number): Column[] {
  const columns: Column[] = [];
  for (const window of windows) {
    const need = minWindowSize(window.kind, window.ladderDensity).h;
    const last = columns.at(-1);
    if (last && last.minHeight + WINDOW_GAP + need <= height) {
      last.windows.push(window);
      last.minHeight += WINDOW_GAP + need;
    } else {
      columns.push({ windows: [window], minHeight: need });
    }
  }
  return columns;
}

function columnWidths(charts: number, sides: number, gap: number, area: Area): { chart: number; side: number } {
  const available = area.w - Math.max(0, charts + sides - 1) * gap;
  if (charts === 0) return { chart: 0, side: available / sides };
  const chartMin = minWindowSize("chart").w;
  const sideTotal = sides * SIDE_COLUMN_WIDTH;
  if (available - sideTotal >= charts * chartMin) return { chart: (available - sideTotal) / charts, side: SIDE_COLUMN_WIDTH };
  const scale = available / (sideTotal + charts * chartMin);
  return { chart: chartMin * scale, side: SIDE_COLUMN_WIDTH * scale };
}

const MIN_SIZE_TOLERANCE = 1e-6;

export function tidyWindows(windows: readonly WindowRef[], area: Area): { rects: Record<WindowId, Rect>; undersized: number } {
  const chartColumns = packColumns(windows.filter((window) => window.kind === "chart"), area.h);
  const sideColumns = packColumns(windows.filter((window) => window.kind !== "chart"), area.h);
  const columns = chartColumns.length + sideColumns.length;
  const gap = Math.min(WINDOW_GAP, area.w / (2 * columns));
  const widths = columnWidths(chartColumns.length, sideColumns.length, gap, area);
  const rects = new Map<WindowId, Rect>();
  let undersized = 0;
  let x = 0;
  const lay = (column: Column, w: number) => {
    const extra = (area.h - column.minHeight) / column.windows.length;
    let y = 0;
    for (const window of column.windows) {
      const min = minWindowSize(window.kind, window.ladderDensity);
      const h = min.h + extra;
      rects.set(window.id, { x, y, w, h });
      if (w < min.w - MIN_SIZE_TOLERANCE || h < min.h - MIN_SIZE_TOLERANCE) undersized++;
      y += h + WINDOW_GAP;
    }
    x += w + gap;
  };
  chartColumns.forEach((column) => lay(column, widths.chart));
  sideColumns.forEach((column) => lay(column, widths.side));
  return { rects: Object.fromEntries(rects), undersized };
}

const MAX_RATIO = 1e4;

const drawable = (rect: Rect): boolean =>
  [rect.x, rect.y, rect.w, rect.h].every((value) => Math.abs(value) <= MAX_RATIO) && rect.w > 0 && rect.h > 0;

const storedRect = (placement: CanvasPlacement, id: WindowId): Rect | undefined => (Object.hasOwn(placement.rects, id) ? placement.rects[id] : undefined);

const sameOrder = (a: readonly WindowId[], b: readonly WindowId[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);

const sameOptionalOrder = (a: readonly WindowId[] | undefined, b: readonly WindowId[] | undefined): boolean => {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return sameOrder(a, b);
};

function pinnedSet(placement: CanvasPlacement): Set<WindowId> {
  return new Set(placement.alwaysOnTop ?? []);
}

function partitionOrder(order: readonly WindowId[], pinned: ReadonlySet<WindowId>): { normal: WindowId[]; top: WindowId[]; order: WindowId[] } {
  const normal: WindowId[] = [];
  const top: WindowId[] = [];
  for (const id of order) {
    if (pinned.has(id)) top.push(id);
    else normal.push(id);
  }
  return { normal, top, order: [...normal, ...top] };
}

export function isAlwaysOnTop(placement: CanvasPlacement, id: WindowId): boolean {
  return placement.alwaysOnTop?.includes(id) ?? false;
}

export function fitCanvas(placement: CanvasPlacement | null, windows: readonly WindowRef[], area: Area): CanvasPlacement {
  if (!placement) {
    const { rects } = tidyWindows(windows, area);
    return {
      rects: Object.fromEntries(Object.entries(rects).map(([id, rect]) => [id, toRatio(rect, area)])),
      order: windows.map(({ id }) => id),
    };
  }
  const listed = new Set(windows.map(({ id }) => id));
  const rects = new Map<WindowId, Rect>();
  let changed = false;
  for (const [key, rect] of Object.entries(placement.rects) as [WindowId, Rect][]) {
    if (listed.has(key) && drawable(rect)) rects.set(key, rect);
    else changed = true;
  }
  const rawOrder = [...new Set(placement.order)].filter((id) => rects.has(id));
  for (const { id, kind, ladderDensity } of windows) {
    if (rawOrder.includes(id)) continue;
    if (!rects.has(id)) {
      const others = [...rects.values()].map((rect) => toPx(rect, area));
      rects.set(id, toRatio(placeNewWindow(kind, others, area, ladderDensity), area));
      changed = true;
    }
    rawOrder.push(id);
  }
  const pinned = new Set((placement.alwaysOnTop ?? []).filter((id) => rects.has(id)));
  const { top, order } = partitionOrder(rawOrder, pinned);
  const alwaysOnTop = top.length > 0 ? top : undefined;
  if (!changed && sameOrder(order, placement.order) && sameOptionalOrder(alwaysOnTop, placement.alwaysOnTop)) return placement;
  const next: CanvasPlacement = { rects: Object.fromEntries(rects), order };
  return alwaysOnTop ? { ...next, alwaysOnTop } : next;
}

export function bringToFront(placement: CanvasPlacement, id: WindowId): CanvasPlacement {
  const { order } = placement;
  if (!order.includes(id)) return placement;
  const pinned = pinnedSet(placement);
  const { normal, top } = partitionOrder(order, pinned);
  const nextTop = pinned.has(id) ? [...top.filter((other) => other !== id), id] : top;
  const nextNormal = pinned.has(id) ? normal : [...normal.filter((other) => other !== id), id];
  const nextOrder = [...nextNormal, ...nextTop];
  const nextAlwaysOnTop = nextTop.length > 0 ? nextTop : undefined;
  if (sameOrder(nextOrder, order) && sameOptionalOrder(nextAlwaysOnTop, placement.alwaysOnTop)) return placement;
  const { alwaysOnTop: _removed, ...rest } = placement;
  return nextAlwaysOnTop ? { ...rest, order: nextOrder, alwaysOnTop: nextAlwaysOnTop } : { ...rest, order: nextOrder };
}

export function setAlwaysOnTop(placement: CanvasPlacement, id: WindowId, on: boolean): CanvasPlacement {
  const { order } = placement;
  if (!order.includes(id)) return placement;
  const pinned = pinnedSet(placement);
  const currentlyOn = pinned.has(id);
  if (currentlyOn === on) {
    const { top, order: normalized } = partitionOrder(order, pinned);
    const alwaysOnTop = top.length > 0 ? top : undefined;
    if (sameOrder(normalized, order) && sameOptionalOrder(alwaysOnTop, placement.alwaysOnTop)) return placement;
    const { alwaysOnTop: _removed, ...rest } = placement;
    return alwaysOnTop ? { ...rest, order: normalized, alwaysOnTop } : { ...rest, order: normalized };
  }
  if (on) {
    pinned.add(id);
    const normal = order.filter((other) => !pinned.has(other));
    const top = [...order.filter((other) => other !== id && pinned.has(other)), id];
    return { ...placement, order: [...normal, ...top], alwaysOnTop: top };
  }
  pinned.delete(id);
  const normal = [...order.filter((other) => other !== id && !pinned.has(other)), id];
  const top = order.filter((other) => pinned.has(other));
  const { alwaysOnTop: _removed, ...rest } = placement;
  return top.length > 0 ? { ...rest, order: [...normal, ...top], alwaysOnTop: top } : { ...rest, order: normal };
}

export function toggleAlwaysOnTop(placement: CanvasPlacement, id: WindowId): CanvasPlacement {
  return setAlwaysOnTop(placement, id, !isAlwaysOnTop(placement, id));
}

export function windowLayers(placement: CanvasPlacement, maximized: WindowId | null = null): ReadonlyMap<WindowId, number> {
  const { order } = partitionOrder(placement.order, pinnedSet(placement));
  const layers = new Map<WindowId, number>();
  order.forEach((id, index) => layers.set(id, index + 1));
  if (maximized !== null && layers.has(maximized)) layers.set(maximized, order.length + 1);
  return layers;
}

export function rectsForArea(placement: CanvasPlacement, windows: readonly WindowRef[], area: Area): Record<WindowId, Rect> {
  const drawn = new Map<WindowId, Rect>();
  for (const { id, kind, ladderDensity } of windows) {
    const stored = storedRect(placement, id);
    if (!stored) continue;
    const px = toPx(stored, area);
    const min = minWindowSize(kind, ladderDensity);
    const w = Math.max(px.w, min.w);
    const h = Math.max(px.h, min.h);
    const grown = w === px.w && h === px.h ? px : { x: clamp(px.x, Math.min(px.x, 0), area.w - w), y: clamp(px.y, Math.min(px.y, 0), area.h - h), w, h };
    drawn.set(id, keepHeadInArea(grown, area));
  }
  return Object.fromEntries(drawn);
}
