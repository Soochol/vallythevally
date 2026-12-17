import type { WatchView } from "../../api/generated/WatchView";

export interface WatchGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly (readonly string[])[];
}

export type WatchPlacement = readonly (readonly string[])[];

export interface WatchGroupScope {
  readonly groupIds: readonly string[];
  readonly knownGroupIds: ReadonlySet<string>;
}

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
    && value.cells.every((cell) => Array.isArray(cell) && cell.every(isGroupId));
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
  if (grid.cols === 1 && grid.rows === 1 && cells.length === 0) return undefined;
  return { cols: grid.cols, rows: grid.rows, cells };
}

export function watchGridFromView(view: WatchView | null | undefined): WatchGrid | undefined {
  if (view === null || view === undefined || view.columns === "auto" || view.columns === 1) return undefined;
  return { cols: view.columns, rows: 1, cells: [] };
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

export function sameWatchGrid(a: WatchGrid | undefined, b: WatchGrid | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.cols === b.cols && a.rows === b.rows && a.cells.length === b.cells.length && a.cells.every((cell, index) => sameIds(cell, b.cells[index]!));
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

export function placeWatchGroups(grid: WatchGrid, groupIds: readonly string[]): WatchPlacement {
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

export const cellOfGroup = (placement: WatchPlacement, groupId: string): number => placement.findIndex((cell) => cell.includes(groupId));

function storePlacement(grid: WatchGrid, placement: WatchPlacement, { groupIds, knownGroupIds }: WatchGroupScope): WatchGrid {
  const here = new Set(groupIds);
  const elsewhere = grid.cells.map((cell) => cell.filter((id) => !here.has(id) && knownGroupIds.has(id)));
  const length = Math.max(placement.length, elsewhere.length);
  const cells = Array.from({ length }, (_, index) => [...(placement[index] ?? []), ...(elsewhere[index] ?? [])]);
  const onlyList = watchCellCount(grid) === 1 && cells.every((cell, index) => (index === 0 ? sameIds(cell, groupIds) : cell.length === 0));
  return { cols: grid.cols, rows: grid.rows, cells: onlyList ? [] : cells };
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

export function moveGroupToCell(grid: WatchGrid, scope: WatchGroupScope, groupId: string, cell: number, before: string | null): WatchGrid {
  if (cell < 0 || cell >= watchCellCount(grid) || !scope.groupIds.includes(groupId) || before === groupId) return grid;
  return storePlacement(grid, insertGroup(placeWatchGroups(grid, scope.groupIds), groupId, cell, before), scope);
}

export function addGroupToCell(grid: WatchGrid, scope: WatchGroupScope, groupId: string, cell: number | null): WatchGrid {
  const placement = placeWatchGroups(grid, scope.groupIds.filter((id) => id !== groupId));
  return storePlacement(grid, insertGroup(placement, groupId, cell ?? freeCell(placement, watchCellCount(grid)), null), scope);
}

export function resizeWatchGrid(grid: WatchGrid, scope: WatchGroupScope, cols: number, rows: number): WatchGrid {
  if (!inRange(cols, MAX_WATCH_COLS) || !inRange(rows, MAX_WATCH_ROWS) || (cols === grid.cols && rows === grid.rows)) return grid;
  const placement = placeWatchGroups(grid, scope.groupIds);
  const stacked = watchCellCount(grid) === 1 && hiddenGroupCount(placement, 1) === 0;
  return storePlacement({ ...grid, cols, rows }, stacked ? spreadGroups(placement[0]!, cols * rows) : placement, scope);
}

export function revealHiddenGroups(grid: WatchGrid, scope: WatchGroupScope): WatchGrid {
  const placement = placeWatchGroups(grid, scope.groupIds);
  const needed = placement.reduce((count, cell, index) => (cell.length > 0 ? index + 1 : count), 0);
  if (needed <= watchCellCount(grid)) return grid;
  let cols = grid.cols;
  while (Math.ceil(needed / cols) > MAX_WATCH_ROWS && cols < MAX_WATCH_COLS) cols += 1;
  return storePlacement({ ...grid, cols, rows: Math.ceil(needed / cols) }, placement, scope);
}
