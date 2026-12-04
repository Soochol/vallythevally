import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Watchlist } from "../api/generated/Watchlist";
import {
  addSymbolToNewGroup,
  createGroup,
  createGroupWithSymbols,
  createWatchlist,
  DEFAULT_WATCHLISTS,
  deleteGroup,
  type DeleteGroupOptions,
  dropRow,
  type DropHow,
  type DropResult,
  type DropTarget,
  duplicateWatchlist,
  listNameFrom,
  MAX_WATCHLISTS,
  moveGroupBy,
  moveSymbol,
  moveSymbolBy,
  normalizeWatchlists,
  type PutOutcome,
  putSymbol,
  putSymbols,
  removeRow,
  removeSymbol,
  renameGroup,
  rowExists,
  sameWatchlist,
  type Transfer,
  transferSymbol,
  type WatchRowRef,
} from "../lib/watchlist";
import { addWatchPack, type WatchPack } from "../features/watch/packs";
import { useUiStore } from "./ui";
import { useLayoutStore } from "./layout";
import type { WindowId } from "../layout/kinds";
import type { ToastUndo } from "./selection";

const applied = (result: DropResult, unchanged: Watchlist): Watchlist => ("list" in result ? result.list : unchanged);

export interface WatchlistRemoval extends Omit<ToastUndo, "run"> {
  restore(lists: readonly Watchlist[], allowRestored?: boolean): Watchlist[] | null;
}

interface WatchlistState {
  lists: readonly Watchlist[];
  revision: number;
  loadedRevision: number | null;
  load(lists: readonly Watchlist[], revision?: number): void;
  create(id: string, name: string): void;
  duplicate(source: string, id: string): void;
  rename(id: string, name: string): void;
  removeList(id: string): void;
  add(list: string, code: SymbolCode): void;
  addAll(list: string, codes: readonly SymbolCode[]): void;
  remove(list: string, code: SymbolCode): void;
  put(list: string, code: SymbolCode, groupId: string | null, before?: SymbolCode | null): { outcome: PutOutcome; undo: WatchlistRemoval | null };
  putAll(list: string, codes: readonly SymbolCode[], groupId: string | null): { added: number; undo: WatchlistRemoval | null };
  applyWatchPack(list: string, pack: WatchPack, groupId: string): { changed: boolean; groupId: string | null; undo: WatchlistRemoval | null };
  createGroupWithSymbols(list: string, id: string, name: string, codes: readonly SymbolCode[]): { created: boolean; undo: WatchlistRemoval | null };
  removeFromListWithUndo(list: string, code: SymbolCode): WatchlistRemoval | null;
  removeRowWithUndo(list: string, row: WatchRowRef): WatchlistRemoval | null;
  move(list: string, row: WatchRowRef, to: number): void;
  moveBy(list: string, row: WatchRowRef, step: -1 | 1): void;
  transfer(from: string, to: string, row: WatchRowRef, how: Transfer, targetGroupId?: string | null): void;
  createGroup(list: string, id: string, name: string, codes?: readonly SymbolCode[]): void;
  addToNewGroup(list: string, code: SymbolCode, id: string, name: string): void;
  moveToNewGroup(list: string, row: WatchRowRef, id: string, name: string): void;
  renameGroup(list: string, id: string, name: string): void;
  moveGroupBy(list: string, id: string, step: -1 | 1): void;
  deleteGroup(list: string, id: string, options?: DeleteGroupOptions): void;
  deleteGroupWithUndo(list: string, id: string, options?: DeleteGroupOptions): WatchlistRemoval | null;
  dropRow(list: string, row: WatchRowRef, target: DropTarget, how: DropHow): void;
}

const looseGroupIds = new Map<string, string>();

function stableLooseGroupId(list: Watchlist): string {
  const known = looseGroupIds.get(list.id);
  if (known !== undefined && !list.groups.some((g) => g.id === known)) return known;
  const created = crypto.randomUUID();
  looseGroupIds.set(list.id, created);
  return created;
}

export const useWatchlistStore = create<WatchlistState>()((set, get) => {
  const edit = (f: (lists: readonly Watchlist[]) => readonly Watchlist[]) =>
    set((s) => {
      const lists = f(s.lists);
      return lists === s.lists ? s : { lists, revision: s.revision + 1 };
    });
  const editList = (id: string, f: (list: Watchlist) => Watchlist) =>
    edit((lists) => {
      const i = lists.findIndex((l) => l.id === id);
      const next = i < 0 ? undefined : f(lists[i]!);
      if (next === undefined || next === lists[i]) return lists;
      return lists.map((l, j) => (j === i ? next : l));
    });
  const editWithUndo = (list: string, transform: (list: Watchlist) => Watchlist): WatchlistRemoval | null => {
    const source = get().lists.find((l) => l.id === list);
    if (!source) return null;
    const after = transform(source);
    if (after === source) return null;
    editList(list, () => after);
    const revision = get().revision;
    const available = () => get().revision === revision && get().lists.includes(after);
    return {
      available,
      restore: (lists, allowRestored = false) => {
        if (!available()) return null;
        const target = lists.find((l) => l.id === list);
        if (!target) return null;
        if (allowRestored && sameWatchlist(target, source)) return [...lists];
        if (!sameWatchlist(target, after)) return null;
        return lists.map((l) => l.id === list ? source : l);
      },
      subscribe: (listener) => useWatchlistStore.subscribe(listener),
    };
  };
  return {
    lists: DEFAULT_WATCHLISTS,
    revision: 0,
    loadedRevision: null,
    load: (lists, revision) => set((s) => {
      const normalized = normalizeWatchlists(lists, stableLooseGroupId).lists;
      const next = normalized.map((incoming) => {
        const current = s.lists.find((l) => l.id === incoming.id);
        return current && sameWatchlist(current, incoming) ? current : incoming;
      });
      return next.length === s.lists.length && next.every((l, i) => l === s.lists[i]) && (revision === undefined || (revision === s.revision && revision === s.loadedRevision))
        ? s : { lists: next, ...(revision === undefined ? {} : { revision, loadedRevision: revision }) };
    }),
    create: (id, name) => edit((lists) => (lists.length >= MAX_WATCHLISTS ? lists : [...lists, createWatchlist(id, name)])),
    duplicate: (source, id) => edit((lists) => {
      const original = lists.find((l) => l.id === source);
      if (!original || lists.length >= MAX_WATCHLISTS) return lists;
      return [...lists, duplicateWatchlist(original, id, listNameFrom(lists, `${original.name} 복사`), () => crypto.randomUUID())];
    }),
    rename: (id, name) => edit((lists) => (lists.some((l) => l.id === id && l.name !== name) ? lists.map((l) => (l.id === id ? { ...l, name } : l)) : lists)),
    removeList: (id) => edit((lists) => (lists.length <= 1 || !lists.some((l) => l.id === id) ? lists : lists.filter((l) => l.id !== id))),
    add: (list, code) => editList(list, (l) => putSymbol(l, code, null).list),
    addAll: (list, codes) => editList(list, (l) => putSymbols(l, codes, null).list),
    remove: (list, code) => editList(list, (l) => removeSymbol(l, code)),
    put: (list, code, groupId, before = null) => {
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { outcome: "missing" as const, undo: null };
      const result = putSymbol(source, code, groupId, before);
      return { outcome: result.outcome, undo: result.outcome === "added" || result.outcome === "joined" ? editWithUndo(list, () => result.list) : null };
    },
    putAll: (list, codes, groupId) => {
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { added: 0, undo: null };
      const result = putSymbols(source, codes, groupId);
      return { added: result.added, undo: result.added > 0 ? editWithUndo(list, () => result.list) : null };
    },
    applyWatchPack: (list, pack, groupId) => {
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { changed: false, groupId: null, undo: null };
      const next = addWatchPack(source, pack, groupId);
      if (next === source) return { changed: false, groupId: null, undo: null };
      const resolvedGroupId = next.groups.find((g) => g.name === pack.name)?.id ?? null;
      return { changed: true, groupId: resolvedGroupId, undo: editWithUndo(list, () => next) };
    },
    createGroupWithSymbols: (list, id, name, codes) => {
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { created: false, undo: null };
      const result = createGroupWithSymbols(source, id, name, codes);
      return { created: result.created, undo: result.created ? editWithUndo(list, () => result.list) : null };
    },
    removeFromListWithUndo: (list, code) => editWithUndo(list, (l) => removeSymbol(l, code)),
    removeRowWithUndo: (list, row) => editWithUndo(list, (l) => removeRow(l, row)),
    move: (list, row, to) => editList(list, (l) => moveSymbol(l, row, to)),
    moveBy: (list, row, step) => editList(list, (l) => moveSymbolBy(l, row, step)),
    transfer: (from, to, row, how, targetGroupId) => edit((lists) => transferSymbol(lists, from, to, row, how, targetGroupId)),
    createGroup: (list, id, name, codes) => editList(list, (l) => createGroup(l, id, name, codes)),
    addToNewGroup: (list, code, id, name) => editList(list, (l) => addSymbolToNewGroup(l, code, id, name)),
    moveToNewGroup: (list, row, id, name) => editList(list, (l) => {
      if (!rowExists(l, row)) return l;
      const created = createGroup(l, id, name);
      return created === l ? l : applied(dropRow(created, row, { groupId: id, before: null }, "move"), l);
    }),
    renameGroup: (list, id, name) => editList(list, (l) => renameGroup(l, id, name)),
    moveGroupBy: (list, id, step) => editList(list, (l) => moveGroupBy(l, id, step)),
    deleteGroup: (list, id, options) => editList(list, (l) => deleteGroup(l, id, options)),
    deleteGroupWithUndo: (list, id, options) => editWithUndo(list, (l) => deleteGroup(l, id, options)),
    dropRow: (list, row, target, how) => editList(list, (l) => applied(dropRow(l, row, target, how), l)),
  };
});

export function activeWatchlist(lists: readonly Watchlist[], activeId: string | null): Watchlist {
  return lists.find((l) => l.id === activeId) ?? lists[0]!;
}

export function useActiveWatchlist(): Watchlist {
  const lists = useWatchlistStore((s) => s.lists);
  const activeId = useUiStore((s) => s.prefs.activeWatchlistId);
  return activeWatchlist(lists, activeId);
}

export function windowWatchlist(lists: readonly Watchlist[], windowList: string | null, activeId: string | null): Watchlist {
  return lists.find((l) => l.id === windowList) ?? activeWatchlist(lists, activeId);
}

const listOfWindow = (windows: readonly { id: string; kind: string; list?: string | null }[], window: WindowId | null): string | null =>
  window === null ? null : windows.find((w) => w.id === window && w.kind === "watchlist")?.list ?? null;

export function useWindowWatchlist(window: WindowId | null): Watchlist {
  const lists = useWatchlistStore((s) => s.lists);
  const activeId = useUiStore((s) => s.prefs.activeWatchlistId);
  const windowList = useLayoutStore((s) => listOfWindow(s.layout.windows, window));
  return windowWatchlist(lists, windowList, activeId);
}

export function chooseWatchlist(window: WindowId | null, id: string) {
  if (window !== null) useLayoutStore.getState().setWindowList(window, id);
  useUiStore.getState().setActiveWatchlist(id);
}
