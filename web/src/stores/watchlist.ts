import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Watchlist } from "../api/generated/Watchlist";
import {
  addMemo,
  allWatchlistSymbols,
  createGroupWithSymbols,
  defaultPutGroup,
  DEFAULT_WATCHLISTS,
  deleteGroup,
  type DeleteGroupOptions,
  dropRow,
  type DropHow,
  type DropResult,
  type DropTarget,
  editMemo,
  foldBlankMemos,
  type MemoContent,
  moveGroupBefore,
  moveSymbol,
  moveSymbolBefore,
  moveSymbolBy,
  normalizeWatchlists,
  type PutOutcome,
  putSymbol,
  putSymbols,
  removeRow,
  removeSymbol,
  rowExists,
  sameWatchlist,
  sameWatchlists,
  type WatchRowRef,
} from "../lib/watchlist";
import { addWatchPackResult, type SymbolPack } from "../lib/watchPacks";
import { useServerModeStore } from "../api/serverMode";
import { useKeyPresenceStore, watchlistSymbolCap } from "./keyPresence";
import type { ToastUndo } from "./selection";

const applied = (result: DropResult, unchanged: Watchlist): Watchlist => ("list" in result ? result.list : unchanged);

export function currentWatchlistSymbolCap(): number | null {
  return watchlistSymbolCap(useKeyPresenceStore.getState(), useServerModeStore.getState().kind === "public");
}

export interface WatchlistRemoval extends Omit<ToastUndo, "run"> {
  restore(lists: readonly Watchlist[], allowRestored?: boolean): Watchlist[] | null;
}

interface WatchlistState {
  lists: readonly Watchlist[];
  revision: number;
  loadedRevision: number | null;
  draftMemoId: string | null;
  setDraftMemo(id: string | null): void;
  load(lists: readonly Watchlist[], revision?: number): void;
  addAll(list: string, codes: readonly SymbolCode[]): { added: number; blocked: number; cap: number | null };
  remove(list: string, code: SymbolCode): void;
  put(list: string, code: SymbolCode, groupId: string, before?: SymbolCode | null): { outcome: PutOutcome; undo: WatchlistRemoval | null; cap: number | null };
  applyWatchPack(list: string, pack: SymbolPack, groupId: string): { changed: boolean; groupId: string | null; added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  createGroupWithSymbols(list: string, id: string, name: string, codes: readonly SymbolCode[]): { created: boolean; added: number; blocked: number; cap: number | null; undo: WatchlistRemoval | null };
  removeFromListWithUndo(list: string, code: SymbolCode): WatchlistRemoval | null;
  removeRowWithUndo(list: string, row: WatchRowRef): WatchlistRemoval | null;
  move(list: string, row: WatchRowRef, to: number): void;
  moveBefore(list: string, row: WatchRowRef, before: SymbolCode | null): void;
  moveBy(list: string, row: WatchRowRef, step: -1 | 1): void;
  moveToNewMemo(list: string, row: WatchRowRef, id: string): WatchlistRemoval | null;
  editMemo(list: string, id: string, content: MemoContent): void;
  editWithUndo(list: string, transform: (list: Watchlist) => Watchlist): WatchlistRemoval | null;
  editListsWithUndo(transform: (lists: readonly Watchlist[]) => readonly Watchlist[] | null): WatchlistRemoval | null;
  moveGroupBefore(list: string, id: string, before: string | null): void;
  deleteGroup(list: string, id: string, options?: DeleteGroupOptions): void;
  dropRow(list: string, row: WatchRowRef, target: DropTarget, how: DropHow): WatchlistRemoval | null;
}

export const useWatchlistStore = create<WatchlistState>()((set, get) => {
  const edit = (f: (lists: readonly Watchlist[]) => readonly Watchlist[]) =>
    set((s) => {
      const lists = f(s.lists);
      return lists === s.lists ? s : { lists, revision: s.revision + 1 };
    });
  const folded = (before: Watchlist | undefined, after: Watchlist): Watchlist => (after === before ? after : foldBlankMemos(after, get().draftMemoId));
  const editList = (id: string, f: (list: Watchlist) => Watchlist) =>
    edit((lists) => {
      const i = lists.findIndex((l) => l.id === id);
      const next = i < 0 ? undefined : folded(lists[i], f(lists[i]!));
      if (next === undefined || next === lists[i]) return lists;
      return lists.map((l, j) => (j === i ? next : l));
    });
  const editWithUndo = (list: string, transform: (list: Watchlist) => Watchlist): WatchlistRemoval | null => {
    const source = get().lists.find((l) => l.id === list);
    if (!source) return null;
    const after = folded(source, transform(source));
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
    };
  };
  const editListsWithUndo = (transform: (lists: readonly Watchlist[]) => readonly Watchlist[] | null): WatchlistRemoval | null => {
    const before = get().lists;
    const after = transform(before)?.map((list) => folded(before.find((l) => l.id === list.id), list)) ?? null;
    if (after === null || after === before || sameWatchlists(before, after)) return null;
    edit(() => after);
    const revision = get().revision;
    const available = () => get().revision === revision && get().lists === after;
    return {
      available,
      restore: (lists, allowRestored = false) => {
        if (!available()) return null;
        if (allowRestored && sameWatchlists(lists, before)) return [...lists];
        if (!sameWatchlists(lists, after)) return null;
        return [...before];
      },
    };
  };
  return {
    lists: DEFAULT_WATCHLISTS,
    revision: 0,
    loadedRevision: null,
    draftMemoId: null,
    setDraftMemo: (id) => set({ draftMemoId: id }),
    load: (lists, revision) => set((s) => {
      const normalized = normalizeWatchlists(lists, undefined, s.draftMemoId).lists;
      const next = normalized.map((incoming) => {
        const current = s.lists.find((l) => l.id === incoming.id);
        return current && sameWatchlist(current, incoming) ? current : incoming;
      });
      return next.length === s.lists.length && next.every((l, i) => l === s.lists[i]) && (revision === undefined || (revision === s.revision && revision === s.loadedRevision))
        ? s : { lists: next, ...(revision === undefined ? {} : { revision, loadedRevision: revision }) };
    }),
    addAll: (list, codes) => {
      const cap = currentWatchlistSymbolCap();
      const lists = get().lists;
      const source = lists.find((l) => l.id === list);
      if (!source) return { added: 0, blocked: 0, cap };
      const groupId = defaultPutGroup(source);
      if (groupId === null) return { added: 0, blocked: 0, cap };
      const result = putSymbols(source, codes, groupId, cap, cap === null ? undefined : allWatchlistSymbols(lists));
      if (result.added > 0) editList(list, () => result.list);
      return { added: result.added, blocked: result.blocked, cap };
    },
    remove: (list, code) => editList(list, (l) => removeSymbol(l, code)),
    put: (list, code, groupId, before = null) => {
      const cap = currentWatchlistSymbolCap();
      const lists = get().lists;
      const source = lists.find((l) => l.id === list);
      if (!source) return { outcome: "missing" as const, undo: null, cap };
      const result = putSymbol(source, code, groupId, before, cap, cap === null ? undefined : allWatchlistSymbols(lists));
      return {
        outcome: result.outcome,
        undo: result.outcome === "added" || result.outcome === "joined" ? editWithUndo(list, () => result.list) : null,
        cap,
      };
    },
    applyWatchPack: (list, pack, groupId) => {
      const cap = currentWatchlistSymbolCap();
      const lists = get().lists;
      const source = lists.find((l) => l.id === list);
      if (!source) return { changed: false, groupId: null, added: 0, blocked: 0, cap, undo: null };
      const result = addWatchPackResult(source, pack, groupId, cap, cap === null ? undefined : allWatchlistSymbols(lists));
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
      const lists = get().lists;
      const source = lists.find((l) => l.id === list);
      if (!source) return { created: false, added: 0, blocked: 0, cap, undo: null };
      const result = createGroupWithSymbols(source, id, name, codes, cap, cap === null ? undefined : allWatchlistSymbols(lists));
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
    moveBefore: (list, row, before) => editList(list, (l) => moveSymbolBefore(l, row, before)),
    moveBy: (list, row, step) => editList(list, (l) => moveSymbolBy(l, row, step)),
    moveToNewMemo: (list, row, id) => editWithUndo(list, (l) => {
      if (!rowExists(l, row)) return l;
      const created = addMemo(l, id, null);
      return created === l ? l : applied(dropRow(created, row, { groupId: id, before: null }, "move"), l);
    }),
    editMemo: (list, id, content) => editList(list, (l) => editMemo(l, id, content)),
    editWithUndo,
    editListsWithUndo,
    moveGroupBefore: (list, id, before) => editList(list, (l) => moveGroupBefore(l, id, before)),
    deleteGroup: (list, id, options) => editList(list, (l) => deleteGroup(l, id, options)),
    dropRow: (list, row, target, how) => editWithUndo(list, (l) => applied(dropRow(l, row, target, how), l)),
  };
});

export const listById = (lists: readonly Watchlist[], id: string): Watchlist | undefined => lists.find((list) => list.id === id);

export const resolveList = (lists: readonly Watchlist[], id: string | null | undefined): Watchlist =>
  (id !== null && id !== undefined ? listById(lists, id) : undefined) ?? lists[0]!;

export const useWatchlists = (): readonly Watchlist[] => useWatchlistStore((s) => s.lists);
