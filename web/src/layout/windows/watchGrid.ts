import type { WatchView } from "../../api/generated/WatchView";

export interface WatchGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly (readonly string[])[];
  readonly hidden?: readonly string[];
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
  return Array.isArray(value.cells)
    && value.cells.length <= MAX_WATCH_CELLS
    && value.cells.every((cell) => Array.isArray(cell) && cell.every(isGroupId))
    && (value.hidden === undefined || value.hidden === null || (Array.isArray(value.hidden) && value.hidden.every(isGroupId)));
}

export function isLegacyWatchView(value: unknown): value is WatchView {
  if (!isRecord(value)) return false;
  const validArrange = value.arrange === "flow" || value.arrange === "board";
  const validColumns = value.columns === 1 || value.columns === 2 || value.columns === 3 || value.columns === 4 || value.columns === "auto";
  return validArrange && validColumns;
}

export function normalizeWatchGrid(grid: WatchGrid | null | undefined): WatchGrid | undefined {
  if (grid === null || grid === undefined) return undefined;
  const seen = new Set<string>();
  const cells = grid.cells.slice(0, MAX_WATCH_CELLS).map((cell) =>
    cell.filter((id) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }));
  while (cells.length > 0 && cells[cells.length - 1]!.length === 0) cells.pop();
  const hidden = [...new Set(grid.hidden ?? [])];
  if (grid.cols === 1 && grid.rows === 1 && cells.length === 0 && hidden.length === 0) return undefined;
  return { cols: grid.cols, rows: grid.rows, cells, ...(hidden.length > 0 ? { hidden } : {}) };
}

export function watchGridFromView(view: WatchView | null | undefined): WatchGrid | undefined {
  if (view === null || view === undefined || view.columns === "auto" || view.columns === 1) return undefined;
  return { cols: view.columns, rows: 1, cells: [] };
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

export function sameWatchGrid(a: WatchGrid | undefined, b: WatchGrid | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.cols === b.cols && a.rows === b.rows && a.cells.length === b.cells.length && a.cells.every((cell, index) => sameIds(cell, b.cells[index]!)) && sameIds(a.hidden ?? [], b.hidden ?? []);
}

export const watchCellCount = (grid: WatchGrid): number => grid.cols * grid.rows;

export const followsListOrder = (grid: WatchGrid): boolean => watchCellCount(grid) === 1 && grid.cells.length === 0;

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
  const placed = grid.cells.map((cell) => cell.filter((id) => waiting.delete(id)));
  if (waiting.size === groupIds.length) return spreadGroups(groupIds, visible);
  while (placed.length < visible) placed.push([]);
  for (const id of groupIds) if (waiting.has(id)) placed[freeCell(placed, visible)]!.push(id);
  return placed;
}

function freeCell(placement: WatchPlacement, visible: number): number {
  const empty = placement.findIndex((cell, index) => index < visible && cell.length === 0);
  return empty < 0 ? 0 : empty;
}

export const hiddenGroupCount = (placement: WatchPlacement, visible: number): number =>
  placement.slice(visible).reduce((count, cell) => count + cell.length, 0);

export function unseenGroups(grid: WatchGrid, groupIds: readonly string[]): readonly string[] {
  const seen = new Set(placeWatchGroups(grid, groupIds).slice(0, watchCellCount(grid)).flat());
  return groupIds.filter((id) => !seen.has(id));
}

export const cellOfGroup = (placement: WatchPlacement, groupId: string): number => placement.findIndex((cell) => cell.includes(groupId));

function storePlacement(grid: WatchGrid, placement: WatchPlacement, groupIds: readonly string[]): WatchGrid {
  const shown = shownGroups(grid, groupIds);
  const placed = new Set(placement.flat());
  const known = new Set(groupIds);
  const waiting = grid.cells.map((cell) => cell.filter((id) => known.has(id) && !placed.has(id)));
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

export function addGroupToCell(grid: WatchGrid, groupIds: readonly string[], groupId: string, cell: number | null): WatchGrid {
  const placement = placeWatchGroups(grid, groupIds.filter((id) => id !== groupId));
  return storePlacement(grid, insertGroup(placement, groupId, cell ?? freeCell(placement, watchCellCount(grid)), null), groupIds);
}

export function resizeWatchGrid(grid: WatchGrid, groupIds: readonly string[], cols: number, rows: number): WatchGrid {
  if (!inRange(cols, MAX_WATCH_COLS) || !inRange(rows, MAX_WATCH_ROWS) || (cols === grid.cols && rows === grid.rows)) return grid;
  const placement = placeWatchGroups(grid, groupIds);
  const stacked = watchCellCount(grid) === 1 && hiddenGroupCount(placement, 1) === 0;
  return storePlacement({ ...grid, cols, rows }, stacked ? spreadGroups(placement[0]!, cols * rows) : placement, groupIds);
}

export function hideGroup(grid: WatchGrid, groupIds: readonly string[], groupId: string): WatchGrid {
  const shown = shownGroups(grid, groupIds);
  if (shown.length <= 1 || !shown.includes(groupId)) return grid;
  const settled = storePlacement(grid, placeWatchGroups(grid, groupIds), groupIds);
  return withHidden(settled, [...(settled.hidden ?? []), groupId]);
}

export function showGroup(grid: WatchGrid, groupIds: readonly string[], groupId: string): WatchGrid {
  if (!groupIds.includes(groupId)) return grid;
  const opened = withHidden(grid, (grid.hidden ?? []).filter((id) => id !== groupId));
  const placement = placeWatchGroups(opened, groupIds);
  const cell = cellOfGroup(placement, groupId);
  const visible = watchCellCount(opened);
  return storePlacement(opened, cell < visible ? placement : insertGroup(placement, groupId, freeCell(placement, visible), null), groupIds);
}

export function showAllGroups(grid: WatchGrid, groupIds: readonly string[]): WatchGrid {
  const opened = withHidden(grid, []);
  const placement = placeWatchGroups(opened, groupIds);
  const needed = placement.reduce((count, cell, index) => (cell.length > 0 ? index + 1 : count), 0);
  if (needed <= watchCellCount(opened)) return storePlacement(opened, placement, groupIds);
  let cols = opened.cols;
  while (Math.ceil(needed / cols) > MAX_WATCH_ROWS && cols < MAX_WATCH_COLS) cols += 1;
  return storePlacement({ ...opened, cols, rows: Math.ceil(needed / cols) }, placement, groupIds);
}

export function keepOnlyGroups(grid: WatchGrid | undefined, groupIds: readonly string[], kept: readonly string[]): WatchGrid | undefined {
  const hidden = groupIds.filter((id) => !kept.includes(id));
  return hidden.length === 0 || hidden.length === groupIds.length ? grid : { ...(grid ?? DEFAULT_WATCH_GRID), hidden };
}
