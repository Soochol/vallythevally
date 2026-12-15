import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Watchlist } from "../api/generated/Watchlist";
import {
  addSymbolToNewGroup,
  createGroup,
  createGroupWithSymbols,
  createWatchlist,
  defaultPutGroup,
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
import { addWatchPackResult, type WatchPack } from "../lib/watchPacks";
import { useServerModeStore } from "../api/serverMode";
import { useKeyPresenceStore, watchlistSymbolCap } from "./keyPresence";
import { useUiStore } from "./ui";
import { useLayoutStore } from "./layout";
import type { WindowId } from "../layout/kinds";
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
  create(id: string, name: string): void;
  duplicate(source: string, id: string): { blocked: boolean; cap: number | null };
  rename(id: string, name: string): void;
  removeList(id: string): void;
  addAll(list: string, codes: readonly SymbolCode[]): { added: number; blocked: number; cap: number | null };
  remove(list: string, code: SymbolCode): void;
  put(list: string, code: SymbolCode, groupId: string, before?: SymbolCode | null): { outcome: PutOutcome; undo: WatchlistRemoval | null; cap: number | null };
  putAll(list: string, codes: readonly SymbolCode[], groupId: string): { added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  applyWatchPack(list: string, pack: WatchPack, groupId: string): { changed: boolean; groupId: string | null; added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  createGroupWithSymbols(list: string, id: string, name: string, codes: readonly SymbolCode[]): { created: boolean; added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  removeFromListWithUndo(list: string, code: SymbolCode): WatchlistRemoval | null;
  removeRowWithUndo(list: string, row: WatchRowRef): WatchlistRemoval | null;
  move(list: string, row: WatchRowRef, to: number): void;
  moveBy(list: string, row: WatchRowRef, step: -1 | 1): void;
  transfer(from: string, to: string, row: WatchRowRef, how: Transfer, targetGroupId?: string | null): { blocked: boolean; cap: number | null };
  createGroup(list: string, id: string, name: string, codes?: readonly SymbolCode[]): void;
  addToNewGroup(list: string, code: SymbolCode, id: string, name: string): { added: boolean; blocked: boolean; cap: number | null };
  moveToNewGroup(list: string, row: WatchRowRef, id: string, name: string): void;
  renameGroup(list: string, id: string, name: string): void;
  moveGroupBy(list: string, id: string, step: -1 | 1): void;
  deleteGroup(list: string, id: string, options?: DeleteGroupOptions): void;
  deleteGroupWithUndo(list: string, id: string, options?: DeleteGroupOptions): WatchlistRemoval | null;
  dropRow(list: string, row: WatchRowRef, target: DropTarget, how: DropHow): void;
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
    create: (id, name) => edit((lists) => (lists.length >= MAX_WATCHLISTS ? lists : [...lists, createWatchlist(id, name)])),
    duplicate: (source, id) => {
      const cap = currentWatchlistSymbolCap();
      const original = get().lists.find((l) => l.id === source);
      if (!original) return { blocked: false, cap };
      if (cap !== null && original.symbols.length > cap) return { blocked: true, cap };
      edit((lists) => {
        const current = lists.find((l) => l.id === source);
        if (!current || lists.length >= MAX_WATCHLISTS) return lists;
        if (cap !== null && current.symbols.length > cap) return lists;
        return [...lists, duplicateWatchlist(current, id, listNameFrom(lists, `${current.name} 복사`), () => crypto.randomUUID())];
      });
      return { blocked: false, cap };
    },
    rename: (id, name) => edit((lists) => (lists.some((l) => l.id === id && l.name !== name) ? lists.map((l) => (l.id === id ? { ...l, name } : l)) : lists)),
    removeList: (id) => edit((lists) => (lists.length <= 1 || !lists.some((l) => l.id === id) ? lists : lists.filter((l) => l.id !== id))),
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
    putAll: (list, codes, groupId) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { added: 0, blocked: 0, cap, undo: null };
      const result = putSymbols(source, codes, groupId, cap);
      return {
        added: result.added,
        blocked: result.blocked,
        cap,
        undo: result.added > 0 ? editWithUndo(list, () => result.list) : null,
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
    transfer: (from, to, row, how, targetGroupId) => {
      const cap = currentWatchlistSymbolCap();
      const lists = get().lists;
      const source = lists.find((l) => l.id === from);
      const target = lists.find((l) => l.id === to);
      if (from !== to && source !== undefined && rowExists(source, row) && target !== undefined) {
        const resolvedGroupId = targetGroupId !== undefined && targetGroupId !== null ? targetGroupId : defaultPutGroup(target);
        const targetGroup = resolvedGroupId === null ? undefined : target.groups.find((g) => g.id === resolvedGroupId);
        if (targetGroup !== undefined && !target.symbols.includes(row.code) && cap !== null && target.symbols.length >= cap) {
          return { blocked: true, cap };
        }
      }
      edit((current) => transferSymbol(current, from, to, row, how, targetGroupId, cap));
      return { blocked: false, cap };
    },
    createGroup: (list, id, name, codes) => editList(list, (l) => createGroup(l, id, name, codes)),
    addToNewGroup: (list, code, id, name) => {
      const cap = currentWatchlistSymbolCap();
      const source = get().lists.find((l) => l.id === list);
      if (!source) return { added: false, blocked: false, cap };
      if (!source.symbols.includes(code) && cap !== null && source.symbols.length >= cap) {
        return { added: false, blocked: true, cap };
      }
      const next = addSymbolToNewGroup(source, code, id, name, cap);
      if (next === source) return { added: false, blocked: false, cap };
      editList(list, () => next);
      return { added: true, blocked: false, cap };
    },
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
