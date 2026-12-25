import { windowId, type WindowId } from "./kinds";

export type Rect = { x: number; y: number; w: number; h: number };

export type DockNode =
  | { kind: "split"; dir: "row" | "column"; ratio: number; first: DockNode; second: DockNode }
  | { kind: "group"; id: string; tabs: WindowId[]; active: WindowId };

export type DockFloat = { id: string; tabs: WindowId[]; active: WindowId; rect: Rect };
export type DockPlacement = { root: DockNode; floats: DockFloat[] };
export type CanvasPlacement = { rects: Record<WindowId, Rect>; order: WindowId[]; alwaysOnTop?: WindowId[] };
export type FilledNeighbour = { window: WindowId; before: Rect; after: Rect };
export type TuckedWindow = { window: WindowId; filled: FilledNeighbour[] };
export type Placement = { v: 1; dock: DockPlacement | null; canvas: CanvasPlacement | null; tucked?: TuckedWindow[] };

export const MAX_DOCK_DEPTH = 32;

type Fields = Record<string, unknown>;

const isFields = (x: unknown): x is Fields => typeof x === "object" && x !== null && !Array.isArray(x);
const isFiniteNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isString = (x: unknown): x is string => typeof x === "string";

function readRect(raw: unknown): Rect | null {
  if (!isFields(raw)) return null;
  const { x, y, w, h } = raw;
  return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(w) && isFiniteNumber(h) ? { x, y, w, h } : null;
}

function readWindowIds(raw: unknown): WindowId[] | null {
  return Array.isArray(raw) && raw.every(isString) ? raw.map(windowId) : null;
}

function readDockNode(raw: unknown, depth: number, groupIds: Set<string>): DockNode | null {
  if (!isFields(raw)) return null;
  if (raw.kind === "group") {
    const { id, active } = raw;
    const tabs = readWindowIds(raw.tabs);
    if (!isString(id) || groupIds.has(id) || !tabs || tabs.length === 0 || !isString(active) || !tabs.includes(windowId(active))) return null;
    groupIds.add(id);
    return { kind: "group", id, tabs, active: windowId(active) };
  }
  if (raw.kind !== "split" || depth >= MAX_DOCK_DEPTH) return null;
  const { dir, ratio } = raw;
  if ((dir !== "row" && dir !== "column") || !isFiniteNumber(ratio) || ratio <= 0 || ratio >= 1) return null;
  const first = readDockNode(raw.first, depth + 1, groupIds);
  const second = first && readDockNode(raw.second, depth + 1, groupIds);
  return first && second ? { kind: "split", dir, ratio, first, second } : null;
}

export function nextFloatId(used: ReadonlySet<string>): string {
  let n = 1;
  while (used.has(`f${n}`)) n += 1;
  return `f${n}`;
}

function readDock(raw: unknown): DockPlacement | null {
  if (!isFields(raw) || !Array.isArray(raw.floats)) return null;
  const root = readDockNode(raw.root, 0, new Set());
  if (!root) return null;
  const floatIds = new Set<string>();
  for (const float of raw.floats) {
    if (!isFields(float)) return null;
    if ("tabs" in float) {
      if ("window" in float || !isString(float.id) || float.id.length === 0 || floatIds.has(float.id)) return null;
      floatIds.add(float.id);
    }
  }
  const floats: DockFloat[] = [];
  for (const float of raw.floats) {
    if (!isFields(float)) return null;
    const rect = readRect(float.rect);
    if (!rect) return null;
    if ("tabs" in float) {
      const tabs = readWindowIds(float.tabs);
      if (!isString(float.id) || !tabs || tabs.length === 0 || !isString(float.active) || !tabs.includes(windowId(float.active))) return null;
      floats.push({ id: float.id, tabs, active: windowId(float.active), rect });
    } else {
      if (!isString(float.window)) return null;
      const id = nextFloatId(floatIds);
      floatIds.add(id);
      const wid = windowId(float.window);
      floats.push({ id, tabs: [wid], active: wid, rect });
    }
  }
  return { root, floats };
}

function readCanvas(raw: unknown): CanvasPlacement | null {
  if (!isFields(raw) || !isFields(raw.rects)) return null;
  const order = readWindowIds(raw.order);
  if (!order) return null;
  const alwaysOnTop = raw.alwaysOnTop === undefined ? undefined : readWindowIds(raw.alwaysOnTop);
  if (raw.alwaysOnTop !== undefined && !alwaysOnTop) return null;
  const rects: [WindowId, Rect][] = [];
  for (const [id, value] of Object.entries(raw.rects)) {
    const rect = readRect(value);
    if (!rect) return null;
    rects.push([windowId(id), rect]);
  }
  const base: CanvasPlacement = { rects: Object.fromEntries(rects) as Record<WindowId, Rect>, order };
  return alwaysOnTop && alwaysOnTop.length > 0 ? { ...base, alwaysOnTop } : base;
}

function readFilled(raw: unknown): FilledNeighbour | null {
  if (!isFields(raw) || !isString(raw.window)) return null;
  const before = readRect(raw.before);
  const after = readRect(raw.after);
  return before && after ? { window: windowId(raw.window), before, after } : null;
}

function readTucked(raw: unknown): TuckedWindow[] | null {
  if (!Array.isArray(raw)) return null;
  const tucked: TuckedWindow[] = [];
  for (const entry of raw) {
    if (!isFields(entry) || !isString(entry.window) || !Array.isArray(entry.filled)) return null;
    const filled: FilledNeighbour[] = [];
    for (const value of entry.filled) {
      const neighbour = readFilled(value);
      if (!neighbour) return null;
      filled.push(neighbour);
    }
    tucked.push({ window: windowId(entry.window), filled });
  }
  return tucked;
}

export function parsePlacement(raw: unknown): Placement {
  if (isFields(raw) && Object.keys(raw).length === 0) return { v: 1, dock: null, canvas: null };
  if (!isFields(raw) || raw.v !== 1) {
    console.warn("배치가 v 1 객체가 아니어서 빈 배치로 엽니다", raw);
    return { v: 1, dock: null, canvas: null };
  }
  const bad: string[] = [];
  const pick = <T>(key: string, value: unknown, read: (x: unknown) => T | null): T | null => {
    if (value === null || value === undefined) return null;
    const parsed = read(value);
    if (!parsed) bad.push(key);
    return parsed;
  };
  const base: Placement = { v: 1, dock: pick("dock", raw.dock, readDock), canvas: pick("canvas", raw.canvas, readCanvas) };
  const tucked = pick("tucked", raw.tucked, readTucked);
  const placement: Placement = tucked && tucked.length > 0 ? { ...base, tucked } : base;
  if (bad.length) console.warn(`배치의 ${bad.join(", ")} 모양이 틀려 버립니다`, raw);
  return placement;
}
