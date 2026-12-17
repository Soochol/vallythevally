import type { WatchGroup } from "../api/generated/WatchGroup";
import type { Watchlist } from "../api/generated/Watchlist";
import type { WatchView } from "../api/generated/WatchView";
import {
  DEFAULT_WATCH_GRID,
  normalizeWatchGrid,
  placeWatchGroups,
  sameWatchGrid,
  watchCellCount,
  watchGridFromView,
  type WatchGrid,
} from "../layout/windows/watchGrid";
import {
  DEFAULT_WATCHLIST_PREFIX,
  listNameFrom,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  reconcileListSymbols,
  REMAINDER_WATCHLIST_NAME,
  sameWatchlist,
} from "../lib/watchlist";

const MAX_WATCHLIST_ID_BYTES = 64;
const utf8 = new TextEncoder();

function clipToBytes(text: string, limit: number): string {
  let used = 0;
  let clipped = "";
  for (const char of text) {
    used += utf8.encode(char).length;
    if (used > limit) break;
    clipped += char;
  }
  return clipped;
}

export type LegacyWatchWindow = {
  readonly id: string;
  readonly grid?: WatchGrid;
  readonly view?: WatchView;
  readonly list?: string;
};

function cellListIdOf(sourceId: string, index: number, taken: ReadonlySet<string>): string {
  const candidate = (suffix: string) => `${clipToBytes(sourceId, MAX_WATCHLIST_ID_BYTES - utf8.encode(suffix).length)}${suffix}`;
  let id = candidate(`:cell-${index}`);
  for (let n = 2; taken.has(id); n += 1) id = candidate(`:cell-${index}-${n}`);
  return id;
}

function firstMemoName(groups: readonly WatchGroup[]): string | null {
  for (const group of groups) {
    const candidate = [...group.name.trim()].slice(0, MAX_WATCHLIST_NAME).join("").trim();
    if (candidate !== "") return candidate;
  }
  return null;
}

function deduplicateSlots(slots: readonly (string | null)[]): (string | null)[] {
  const seen = new Set<string>();
  return slots.map((id) => {
    if (id === null || seen.has(id)) return null;
    seen.add(id);
    return id;
  });
}

export function migrateWindowGrid(raw: Omit<LegacyWatchWindow, "id">, lists: readonly Watchlist[]): WatchGrid | undefined {
  if (raw.grid?.slots !== undefined) return normalizeWatchGrid(raw.grid);
  const base = normalizeWatchGrid(raw.grid) ?? watchGridFromView(raw.view);
  if (raw.list !== undefined && lists.some((list) => list.id === raw.list)) {
    if (base === undefined) return { cols: 1, rows: 1, slots: [raw.list] };
    if ((base.cells?.length ?? 0) === 0 && (base.hidden?.length ?? 0) === 0) {
      return normalizeWatchGrid({ cols: base.cols, rows: base.rows, slots: [raw.list] });
    }
  }
  if (base === undefined) return undefined;
  const groupToList = new Map<string, string>();
  const allGroupIds: string[] = [];
  for (const list of lists) {
    for (const group of list.groups) {
      groupToList.set(group.id, list.id);
      allGroupIds.push(group.id);
    }
  }
  const placement = placeWatchGroups(base, allGroupIds);
  const rawSlots = placement.map((cell) => {
    for (const groupId of cell) {
      const listId = groupToList.get(groupId);
      if (listId !== undefined) return listId;
    }
    return null;
  });
  return normalizeWatchGrid({ cols: base.cols, rows: base.rows, slots: deduplicateSlots(rawSlots) });
}

export function migrateWatchlistToCellLists(
  source: Watchlist,
  windows: readonly LegacyWatchWindow[],
  newListId?: (index: number, taken: ReadonlySet<string>) => string,
): { readonly lists: readonly Watchlist[]; readonly windowGrids: ReadonlyMap<string, WatchGrid>; readonly changed: boolean } {
  if (windows.length === 0) {
    const name = firstMemoName(source.groups) ?? `${DEFAULT_WATCHLIST_PREFIX}1`;
    const list: Watchlist = {
      id: source.id,
      name,
      symbols: reconcileListSymbols(source.symbols, source.groups),
      groups: [...source.groups],
    };
    return { lists: [list], windowGrids: new Map(), changed: !sameWatchlist(source, list) };
  }
  const groupById = new Map(source.groups.map((group) => [group.id, group]));
  const allGroupIds = source.groups.map((group) => group.id);
  let primary = {
    window: windows[0]!,
    grid: normalizeWatchGrid(windows[0]!.grid) ?? watchGridFromView(windows[0]!.view) ?? DEFAULT_WATCH_GRID,
    placement: [] as readonly (readonly string[])[],
    visible: -1,
  };
  for (const window of windows) {
    const grid = normalizeWatchGrid(window.grid) ?? watchGridFromView(window.view) ?? DEFAULT_WATCH_GRID;
    const placement = placeWatchGroups(grid, allGroupIds);
    const visible = placement.slice(0, watchCellCount(grid)).reduce((count, cell) => count + cell.length, 0);
    if (visible > primary.visible) primary = { window, grid, placement, visible };
  }
  const buckets: { groups: WatchGroup[]; forcedName?: string }[] = [];
  const cellToBucket = new Map<number, number>();
  const placedIds = new Set<string>();
  primary.placement.forEach((cell, cellIndex) => {
    const groups = cell.map((id) => groupById.get(id)).filter((group): group is WatchGroup => group !== undefined);
    if (groups.length === 0) return;
    cellToBucket.set(cellIndex, buckets.length);
    buckets.push({ groups });
    for (const group of groups) placedIds.add(group.id);
  });
  const hiddenSet = new Set(primary.grid.hidden ?? []);
  const hiddenGroups = source.groups.filter((group) => hiddenSet.has(group.id) && !placedIds.has(group.id));
  if (hiddenGroups.length > 0) buckets.push({ groups: hiddenGroups, forcedName: REMAINDER_WATCHLIST_NAME });
  if (buckets.length > MAX_WATCHLISTS) {
    const last = buckets[MAX_WATCHLISTS - 1]!;
    for (let index = MAX_WATCHLISTS; index < buckets.length; index += 1) {
      last.groups.push(...buckets[index]!.groups);
    }
    for (const [cellIndex, bucketIndex] of cellToBucket) {
      if (bucketIndex >= MAX_WATCHLISTS) cellToBucket.set(cellIndex, MAX_WATCHLISTS - 1);
    }
    buckets.length = MAX_WATCHLISTS;
  }
  if (buckets.length === 0) buckets.push({ groups: [...source.groups] });
  const takenIds = new Set<string>([source.id]);
  const lists: Watchlist[] = [];
  buckets.forEach((bucket, index) => {
    const base = bucket.forcedName ?? firstMemoName(bucket.groups) ?? `${DEFAULT_WATCHLIST_PREFIX}${index + 1}`;
    const name = listNameFrom(lists, base);
    const id = index === 0 ? source.id : (newListId ? newListId(index, takenIds) : cellListIdOf(source.id, index, takenIds));
    takenIds.add(id);
    lists.push({ id, name, symbols: reconcileListSymbols(source.symbols, bucket.groups), groups: bucket.groups });
  });
  const windowGrids = new Map<string, WatchGrid>();
  const primarySlots = deduplicateSlots(Array.from({ length: primary.placement.length }, (_, cellIndex) => {
    const bucketIndex = cellToBucket.get(cellIndex);
    return bucketIndex === undefined ? null : lists[bucketIndex]!.id;
  }));
  const primaryHadLayout = primary.window.grid !== undefined || primary.window.view !== undefined || primary.window.list !== undefined;
  const primaryNext = primaryHadLayout || lists.length > 1
    ? normalizeWatchGrid({ cols: primary.grid.cols, rows: primary.grid.rows, slots: primarySlots })
    : undefined;
  if (primaryNext !== undefined) windowGrids.set(primary.window.id, primaryNext);
  for (const window of windows) {
    if (window.id === primary.window.id) continue;
    const migrated = migrateWindowGrid(window, lists);
    if (migrated !== undefined) windowGrids.set(window.id, migrated);
  }
  const changed = lists.length !== 1
    || !sameWatchlist(source, lists[0]!)
    || windows.some((window) => !sameWatchGrid(window.grid, windowGrids.get(window.id)));
  return { lists, windowGrids, changed };
}
