import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Watchlist } from "../api/generated/Watchlist";
import {
  createGroup,
  createGroupWithSymbols,
  defaultPutGroup,
  DEFAULT_WATCHLISTS,
  deleteGroup,
  type DeleteGroupOptions,
  dropRow,
  type DropHow,
  type DropResult,
  type DropTarget,
  moveGroupBefore,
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
  type WatchRowRef,
} from "../lib/watchlist";
import { addWatchPackResult, type WatchPack } from "../lib/watchPacks";
import { useServerModeStore } from "../api/serverMode";
import { useKeyPresenceStore, watchlistSymbolCap } from "./keyPresence";
import type { ToastUndo } from "./selection";

const applied = (result: DropResult, unchanged: Watchlist): Watchlist => ("list" in result ? result.list : unchanged);

function currentWatchlistSymbolCap(): number | null {
  return watchlistSymbolCap(useKeyPresenceStore.getState(), useServerModeStore.getState().kind === "public");
}

export interface WatchlistRemoval extends Omit<ToastUndo, "run"> {
  restore(lists: readonly Watchlist[], allowRestored?: boolean): Watchlist[] | null;
}

interface WatchlistState {
  lists: readonly Watchlist[];
  revision: number;
  loadedRevision: number | null;
  load(lists: readonly Watchlist[], revision?: number): void;
  addAll(list: string, codes: readonly SymbolCode[]): { added: number; blocked: number; cap: number | null };
  remove(list: string, code: SymbolCode): void;
  put(list: string, code: SymbolCode, groupId: string, before?: SymbolCode | null): { outcome: PutOutcome; undo: WatchlistRemoval | null; cap: number | null };
  applyWatchPack(list: string, pack: WatchPack, groupId: string): { changed: boolean; groupId: string | null; added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  createGroupWithSymbols(list: string, id: string, name: string, codes: readonly SymbolCode[]): { created: boolean; added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  removeFromListWithUndo(list: string, code: SymbolCode): WatchlistRemoval | null;
  removeRowWithUndo(list: string, row: WatchRowRef): WatchlistRemoval | null;
  move(list: string, row: WatchRowRef, to: number): void;
  moveBy(list: string, row: WatchRowRef, step: -1 | 1): void;
  createGroup(list: string, id: string, name: string, codes?: readonly SymbolCode[]): void;
  addToNewGroup(list: string, code: SymbolCode, id: string, name: string): { added: boolean; blocked: boolean; cap: number | null };
  moveToNewGroup(list: string, row: WatchRowRef, id: string, name: string): void;
  renameGroup(list: string, id: string, name: string): void;
  moveGroupBy(list: string, id: string, step: -1 | 1): void;
  moveGroupBefore(list: string, id: string, before: string | null): void;
  deleteGroup(list: string, id: string, options?: DeleteGroupOptions): void;
  deleteGroupWithUndo(list: string, id: string, options?: DeleteGroupOptions): WatchlistRemoval | null;
  dropRow(list: string, row: WatchRowRef, target: DropTarget, how: DropHow): WatchlistRemoval | null;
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
      const normalized = normalizeWatchlists(lists).lists;
      const next = normalized.map((incoming) => {
        const current = s.lists.find((l) => l.id === incoming.id);
        return current && sameWatchlist(current, incoming) ? current : incoming;
      });
      return next.length === s.lists.length && next.every((l, i) => l === s.lists[i]) && (revision === undefined || (revision === s.revision && revision === s.loadedRevision))
        ? s : { lists: next, ...(revision === undefined ? {} : { revision, loadedRevision: revision }) };
    }),
    addAll: (list, codes) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { added: 0, blocked: 0, cap };
      const groupId = defaultPutGroup(source);
      if (groupId === null) return { added: 0, blocked: 0, cap };
      const result = putSymbols(source, codes, groupId, cap);
      if (result.added > 0) editList(list, () => result.list);
      return { added: result.added, blocked: result.blocked, cap };
    },
    remove: (list, code) => editList(list, (l) => removeSymbol(l, code)),
    put: (list, code, groupId, before = null) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { outcome: "missing" as const, undo: null, cap };
      const result = putSymbol(source, code, groupId, before, cap);
      return {
        outcome: result.outcome,
        undo: result.outcome === "added" || result.outcome === "joined" ? editWithUndo(list, () => result.list) : null,
        cap,
      };
    },
    applyWatchPack: (list, pack, groupId) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { changed: false, groupId: null, added: 0, blocked: 0, cap, undo: null };
      const result = addWatchPackResult(source, pack, groupId, cap);
      if (result.list === source) {
        return { changed: false, groupId: null, added: 0, blocked: result.blocked, cap, undo: null };
      }
      const resolvedGroupId = result.list.groups.find((g) => g.name === pack.name)?.id ?? null;
      return {
        changed: true,
        groupId: resolvedGroupId,
        added: result.added,
        blocked: result.blocked,
        cap,
        undo: editWithUndo(list, () => result.list),
      };
    },
    createGroupWithSymbols: (list, id, name, codes) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { created: false, added: 0, blocked: 0, cap, undo: null };
      const result = createGroupWithSymbols(source, id, name, codes, cap);
      return {
        created: result.created,
        added: result.added,
        blocked: result.blocked,
        cap,
        undo: result.created ? editWithUndo(list, () => result.list) : null,
      };
    },
    removeFromListWithUndo: (list, code) => editWithUndo(list, (l) => removeSymbol(l, code)),
    removeRowWithUndo: (list, row) => editWithUndo(list, (l) => removeRow(l, row)),
    move: (list, row, to) => editList(list, (l) => moveSymbol(l, row, to)),
    moveBy: (list, row, step) => editList(list, (l) => moveSymbolBy(l, row, step)),
    createGroup: (list, id, name, codes) => editList(list, (l) => createGroup(l, id, name, codes)),
    addToNewGroup: (list, code, id, name) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { added: false, blocked: false, cap };
      const result = createGroupWithSymbols(source, id, name, [code], cap);
      if (result.created) editList(list, () => result.list);
      return { added: result.created, blocked: result.blocked > 0, cap };
    },
    moveToNewGroup: (list, row, id, name) => editList(list, (l) => {
      if (!rowExists(l, row)) return l;
      const created = createGroup(l, id, name);
      return created === l ? l : applied(dropRow(created, row, { groupId: id, before: null }, "move"), l);
    }),
    renameGroup: (list, id, name) => editList(list, (l) => renameGroup(l, id, name)),
    moveGroupBy: (list, id, step) => editList(list, (l) => moveGroupBy(l, id, step)),
    moveGroupBefore: (list, id, before) => editList(list, (l) => moveGroupBefore(l, id, before)),
    deleteGroup: (list, id, options) => editList(list, (l) => deleteGroup(l, id, options)),
    deleteGroupWithUndo: (list, id, options) => editWithUndo(list, (l) => deleteGroup(l, id, options)),
    dropRow: (list, row, target, how) => editWithUndo(list, (l) => applied(dropRow(l, row, target, how), l)),
  };
});

export function watchlistOf(lists: readonly Watchlist[]): Watchlist {
  return lists[0]!;
}

export const useWatchlist = (): Watchlist => useWatchlistStore((s) => watchlistOf(s.lists));
