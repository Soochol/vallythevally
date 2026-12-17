import type { WatchView } from "../../api/generated/WatchView";

export interface WatchGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cells?: readonly (readonly string[])[];
  readonly hidden?: readonly string[];
  readonly slots?: readonly (string | null)[];
}

export type WatchPlacement = readonly (readonly string[])[];

export const MAX_WATCH_COLS = 12;
export const MAX_WATCH_ROWS = 4;
const MAX_WATCH_CELLS = MAX_WATCH_COLS * MAX_WATCH_ROWS;
const MAX_GROUP_ID_BYTES = 64;

export const DEFAULT_WATCH_GRID: WatchGrid = Object.freeze({ cols: 1, rows: 1, cells: Object.freeze([]) });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const inRange = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
const isGroupId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && new TextEncoder().encode(value).length <= MAX_GROUP_ID_BYTES;

export function isWatchGrid(value: unknown): value is WatchGrid {
  if (!isRecord(value) || !inRange(value.cols, MAX_WATCH_COLS) || !inRange(value.rows, MAX_WATCH_ROWS)) return false;
  const validCells = value.cells === undefined
    || (Array.isArray(value.cells)
      && value.cells.length <= MAX_WATCH_CELLS
      && value.cells.every((cell) => Array.isArray(cell) && cell.every(isGroupId)));
  const validHidden = value.hidden === undefined || value.hidden === null || (Array.isArray(value.hidden) && value.hidden.every(isGroupId));
  const validSlots = value.slots === undefined
    || (Array.isArray(value.slots)
      && value.slots.length <= MAX_WATCH_CELLS
      && value.slots.every((slot) => slot === null || isGroupId(slot)));
  return validCells && validHidden && validSlots;
}

export function isLegacyWatchView(value: unknown): value is WatchView {
  if (!isRecord(value)) return false;
  const validArrange = value.arrange === "flow" || value.arrange === "board";
  const validColumns = value.columns === 1 || value.columns === 2 || value.columns === 3 || value.columns === 4 || value.columns === "auto";
  return validArrange && validColumns;
}

function trimSlots(slots: readonly (string | null)[]): (string | null)[] {
  const next = [...slots];
  while (next.length > 0 && next[next.length - 1] === null) next.pop();
  return next;
}

export function normalizeWatchGrid(grid: WatchGrid | null | undefined): WatchGrid | undefined {
  if (grid === null || grid === undefined) return undefined;
  const seen = new Set<string>();
  const cells = (grid.cells ?? []).slice(0, MAX_WATCH_CELLS).map((cell) =>
    cell.filter((id) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }));
  while (cells.length > 0 && cells[cells.length - 1]!.length === 0) cells.pop();
  const hidden = [...new Set(grid.hidden ?? [])];
  let slots: (string | null)[] | undefined;
  if (grid.slots !== undefined) {
    const seenSlots = new Set<string>();
    slots = trimSlots(grid.slots.slice(0, MAX_WATCH_CELLS).map((id) => {
      if (id === null || seenSlots.has(id)) return null;
      seenSlots.add(id);
      return id;
    }));
  }
  if (grid.cols === 1 && grid.rows === 1 && cells.length === 0 && hidden.length === 0 && slots === undefined) return undefined;
  const includeCells = cells.length > 0 || (slots === undefined && grid.cells !== undefined);
  return {
    cols: grid.cols,
    rows: grid.rows,
    ...(includeCells ? { cells } : {}),
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(slots !== undefined ? { slots } : {}),
  };
}

export function watchGridFromView(view: WatchView | null | undefined): WatchGrid | undefined {
  if (view === null || view === undefined || view.columns === "auto" || view.columns === 1) return undefined;
  return { cols: view.columns, rows: 1, cells: [] };
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

const sameSlots = (a: readonly (string | null)[] | undefined, b: readonly (string | null)[] | undefined): boolean => {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((slot, index) => slot === b[index]);
};

export function sameWatchGrid(a: WatchGrid | undefined, b: WatchGrid | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const aCells = a.cells ?? [];
  const bCells = b.cells ?? [];
  return a.cols === b.cols
    && a.rows === b.rows
    && aCells.length === bCells.length
    && aCells.every((cell, index) => sameIds(cell, bCells[index]!))
    && sameIds(a.hidden ?? [], b.hidden ?? [])
    && sameSlots(a.slots, b.slots);
}

export const watchCellCount = (grid: WatchGrid): number => grid.cols * grid.rows;

export const followsListOrder = (grid: WatchGrid): boolean => watchCellCount(grid) === 1 && (grid.cells?.length ?? 0) === 0;

export function resolveCellSlots(grid: WatchGrid, knownIds: readonly string[]): (string | null)[] {
  if (grid.slots === undefined) return [knownIds[0] ?? null];
  const known = new Set(knownIds);
  const seen = new Set<string>();
  return grid.slots.slice(0, MAX_WATCH_CELLS).map((id) => {
    if (id === null || !known.has(id) || seen.has(id)) return null;
    seen.add(id);
    return id;
  });
}

export function visibleCellSlots(grid: WatchGrid, knownIds: readonly string[]): (string | null)[] {
  const resolved = resolveCellSlots(grid, knownIds);
  return Array.from({ length: watchCellCount(grid) }, (_, index) => resolved[index] ?? null);
}

export function assignCellSlot(grid: WatchGrid, cell: number, listId: string | null, knownIds: readonly string[]): WatchGrid {
  const count = watchCellCount(grid);
  if (cell < 0 || cell >= count) return grid;
  if (listId !== null && !knownIds.includes(listId)) return grid;
  const slots = resolveCellSlots(grid, knownIds);
  while (slots.length <= cell) slots.push(null);
  const was = slots[cell] ?? null;
  if (listId !== null) {
    const other = slots.indexOf(listId);
    if (other >= 0 && other !== cell) slots[other] = other < count ? was : null;
  }
  slots[cell] = listId;
  return { cols: grid.cols, rows: grid.rows, slots: trimSlots(slots) };
}

export function resizeWatchGridSlots(grid: WatchGrid, cols: number, rows: number, knownIds: readonly string[]): WatchGrid {
  if (!inRange(cols, MAX_WATCH_COLS) || !inRange(rows, MAX_WATCH_ROWS) || (cols === grid.cols && rows === grid.rows)) return grid;
  return { cols, rows, slots: trimSlots(resolveCellSlots(grid, knownIds)) };
}

export function clearListFromGrid(grid: WatchGrid, listId: string, knownIds: readonly string[]): WatchGrid {
  const resolved = resolveCellSlots(grid, knownIds);
  if (!resolved.includes(listId)) return grid;
  return { cols: grid.cols, rows: grid.rows, slots: trimSlots(resolved.map((id) => (id === listId ? null : id))) };
}

export function hiddenSlotCount(grid: WatchGrid, cols: number, rows: number, knownIds: readonly string[]): number {
  return resolveCellSlots(grid, knownIds).slice(cols * rows).filter((id) => id !== null).length;
}

export function cellOfList(slots: readonly (string | null)[], count: number, listId: string): number | null {
  const index = slots.slice(0, count).indexOf(listId);
  return index < 0 ? null : index;
}

function spreadGroups(groupIds: readonly string[], cellCount: number): string[][] {
  const each = Math.floor(groupIds.length / cellCount);
  const extra = groupIds.length % cellCount;
  let from = 0;
  return Array.from({ length: cellCount }, (_, index) => {
    const size = each + (index < extra ? 1 : 0);
    const cell = groupIds.slice(from, from + size);
    from += size;
    return cell;
  });
}

const shownGroups = (grid: WatchGrid, groupIds: readonly string[]): readonly string[] =>
  grid.hidden === undefined ? groupIds : groupIds.filter((id) => !grid.hidden!.includes(id));

export function placeWatchGroups(grid: WatchGrid, known: readonly string[]): WatchPlacement {
  const groupIds = shownGroups(grid, known);
  const visible = watchCellCount(grid);
  const waiting = new Set(groupIds);
  const placed = (grid.cells ?? []).map((cell) => cell.filter((id) => waiting.delete(id)));
  if (waiting.size === groupIds.length) return spreadGroups(groupIds, visible);
  while (placed.length < visible) placed.push([]);
  groupIds.forEach((id, index) => {
    if (waiting.has(id)) placeBesideNeighbor(placed, groupIds, index, waiting);
  });
  return placed;
}

function placeBesideNeighbor(placed: string[][], groupIds: readonly string[], index: number, waiting: Set<string>): void {
  const id = groupIds[index]!;
  const above = groupIds[index - 1];
  const below = groupIds.slice(index + 1).find((next) => !waiting.has(next));
  const neighbor = above ?? below;
  const cell = neighbor === undefined ? undefined : placed.find((ids) => ids.includes(neighbor));
  if (cell === undefined || neighbor === undefined) placed[0]!.push(id);
  else cell.splice(cell.indexOf(neighbor) + (above === undefined ? 0 : 1), 0, id);
  waiting.delete(id);
}

export const hiddenGroupCount = (placement: WatchPlacement, visible: number): number =>
  placement.slice(visible).reduce((count, cell) => count + cell.length, 0);

export const cellOfGroup = (placement: WatchPlacement, groupId: string): number => placement.findIndex((cell) => cell.includes(groupId));

function storePlacement(grid: WatchGrid, placement: WatchPlacement, groupIds: readonly string[]): WatchGrid {
  const shown = shownGroups(grid, groupIds);
  const placed = new Set(placement.flat());
  const known = new Set(groupIds);
  const waiting = (grid.cells ?? []).map((cell) => cell.filter((id) => known.has(id) && !placed.has(id)));
  const onlyList = watchCellCount(grid) === 1 && placement.every((cell, index) => (index === 0 ? sameIds(cell, shown) : cell.length === 0));
  const length = Math.max(placement.length, waiting.length);
  const cells = onlyList ? [] : Array.from({ length }, (_, index) => [...(placement[index] ?? []), ...(waiting[index] ?? [])]);
  return withHidden({ ...grid, cells }, (grid.hidden ?? []).filter((id) => known.has(id)));
}

function withHidden({ hidden: _hidden, ...grid }: WatchGrid, hidden: readonly string[]): WatchGrid {
  return hidden.length === 0 ? grid : { ...grid, hidden };
}

function insertGroup(placement: WatchPlacement, groupId: string, cell: number, before: string | null): WatchPlacement {
  return placement.map((ids, index) => {
    const rest = ids.filter((id) => id !== groupId);
    if (index !== cell) return rest;
    const at = before === null ? -1 : rest.indexOf(before);
    rest.splice(at < 0 ? rest.length : at, 0, groupId);
    return rest;
  });
}

export function moveGroupToCell(grid: WatchGrid, groupIds: readonly string[], groupId: string, cell: number, before: string | null): WatchGrid {
  if (cell < 0 || cell >= watchCellCount(grid) || !shownGroups(grid, groupIds).includes(groupId) || before === groupId) return grid;
  return storePlacement(grid, insertGroup(placeWatchGroups(grid, groupIds), groupId, cell, before), groupIds);
}

export function addGroupToCell(grid: WatchGrid, groupIds: readonly string[], groupId: string, cell: number, before: string | null = null): WatchGrid {
  const placement = placeWatchGroups(grid, groupIds.filter((id) => id !== groupId));
  return storePlacement(grid, insertGroup(placement, groupId, cell, before), groupIds);
}

export function arrangeCell(grid: WatchGrid, groupIds: readonly string[], cell: number, ids: readonly string[]): WatchGrid {
  const placement = placeWatchGroups(grid, groupIds).map((placed, index) => (index === cell ? ids : placed.filter((id) => !ids.includes(id))));
  return storePlacement(grid, placement, groupIds);
}

export function resizeWatchGrid(grid: WatchGrid, groupIds: readonly string[], cols: number, rows: number): WatchGrid {
  if (!inRange(cols, MAX_WATCH_COLS) || !inRange(rows, MAX_WATCH_ROWS) || (cols === grid.cols && rows === grid.rows)) return grid;
  const opened = cols * rows > watchCellCount(grid) ? withHidden(grid, []) : grid;
  return storePlacement({ ...opened, cols, rows }, placeWatchGroups(opened, groupIds), groupIds);
}

export function hideGroup(grid: WatchGrid, groupIds: readonly string[], groupId: string): WatchGrid {
  const shown = shownGroups(grid, groupIds);
  if (shown.length <= 1 || !shown.includes(groupId)) return grid;
  const settled = storePlacement(grid, placeWatchGroups(grid, groupIds), groupIds);
  return withHidden(settled, [...(settled.hidden ?? []), groupId]);
}

export function keepOnlyGroups(grid: WatchGrid | undefined, groupIds: readonly string[], kept: readonly string[]): WatchGrid | undefined {
  const hidden = groupIds.filter((id) => !kept.includes(id));
  return hidden.length === 0 || hidden.length === groupIds.length ? grid : { ...(grid ?? DEFAULT_WATCH_GRID), hidden };
}
