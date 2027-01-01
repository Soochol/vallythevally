import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import {
  assignCellSlot,
  clearListFromGrid,
  DEFAULT_WATCH_GRID,
  resolveCellSlots,
  sameWatchGrid,
  type WatchGrid,
} from "../../layout/windows/watchGrid";
import { toward } from "../../lib/josa";
import { readLastMemoStyle } from "../../lib/memoStyle";
import {
  addMemo,
  addMemoAboveRow,
  allWatchlistSymbols,
  createList,
  defaultPutGroup,
  deleteList,
  dropRow,
  dropRowAcrossLists,
  type DropTarget,
  editMemo as editWatchMemo,
  foldBlankMemos,
  isBlankMemo,
  isPlainBlankMemo,
  MAX_WATCH_GROUPS,
  MAX_WATCHLISTS,
  type MemoContent,
  type MemoInitialStyle,
  type MemoPlace,
  type MemoSpot,
  memoSpotBy,
  moveGroupBefore,
  moveMemo,
  moveMemoAcrossLists,
  moveRowInCell,
  type PutOutcome,
  putSymbol,
  removeMemo,
  removeSymbol,
  renameList,
  rowExists,
  type RowStep,
  validateWatchlistName,
  WATCHLIST_TITLE,
  type WatchRowRef,
} from "../../lib/watchlist";
import { addWatchPackResult, removeWatchPack, type SymbolPack } from "../../lib/watchPacks";
import { commitWatchlist } from "../../persist/autosave";
import { useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { currentWatchlistSymbolCap, listById, resolveList, type WatchlistRemoval, useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast, watchlistPartialAddToast } from "../../vault-client/directFeedCopy";
import { requestWatchReveal } from "./watchReveal";

export interface WatchSymbol {
  readonly code: SymbolCode;
  readonly name: string;
}

export type WatchRowDrop = "move" | "copy";

export type WatchlistNameRefusal = "empty" | "too_long" | "duplicate";

const UNDO_CONFLICT = "다른 곳에서 바뀌어 되돌리지 못했습니다";
const UNDO_UNREAD = "관심종목을 확인하지 못해 되돌리지 않았습니다. 다시 불러와 주세요";
const MEMO_LIMIT = `메모는 ${MAX_WATCH_GROUPS}개까지입니다`;

const watchlists = () => useWatchlistStore.getState();

const toast = (text: string, undo?: ToastUndo | null) => useSelectionStore.getState().showToast(text, undo ?? undefined);

function undoOf(edit: WatchlistRemoval | null, onRestored?: () => void): ToastUndo | null {
  if (!edit) return null;
  let used = false;
  const available = () => !used && edit.available();
  return {
    available,
    run: () => {
      if (!available()) return;
      used = true;
      void commitWatchlist({
        next: (latest, previous) => {
          const lists = edit.restore(latest.lists, previous.kind === "failed");
          return lists && { lists };
        },
        still: edit.available,
      }).then(
        (outcome) => {
          if (outcome === "committed") onRestored?.();
          else if (outcome === "conflict") toast(UNDO_CONFLICT);
        },
        () => toast(UNDO_UNREAD),
      );
    },
  };
}

function storedWatchGrid(windowId: WindowId): WatchGrid | undefined {
  const window = useLayoutStore.getState().layout.windows.find((w) => w.id === windowId);
  return window?.kind === "watchlist" ? window.grid : undefined;
}

interface WatchGridChange {
  readonly windowId: WindowId;
  readonly next: WatchGrid;
}

function changeWatchGrids(changes: readonly WatchGridChange[]): () => void {
  const layout = useLayoutStore.getState();
  const layoutId = layout.layout.id;
  const applied = changes.map(({ windowId, next }) => {
    const before = storedWatchGrid(windowId);
    layout.setWindowWatchGrid(windowId, next);
    return { windowId, before, after: storedWatchGrid(windowId) };
  });
  return () => {
    const current = useLayoutStore.getState();
    if (current.layout.id !== layoutId) return;
    for (const change of applied) {
      if (sameWatchGrid(storedWatchGrid(change.windowId), change.after)) current.setWindowWatchGrid(change.windowId, change.before ?? null);
    }
  };
}

export function putWatchSymbol(list: Watchlist, symbol: WatchSymbol, groupId: string, before: SymbolCode | null = null, above?: string): PutOutcome {
  const targetGroup = list.groups.find((g) => g.id === groupId);
  if (targetGroup === undefined) return "missing";
  const targetName = above !== undefined ? `${above} 위` : targetGroup.name || WATCHLIST_TITLE;
  const { outcome, undo, cap } = watchlists().put(list.id, symbol.code, targetGroup.id, before);
  if (outcome === "already") toast(`이미 ${targetName}에 있습니다`);
  else if (outcome === "limit" && cap !== null) toast(watchlistCapToast(cap));
  else if (outcome === "added" || outcome === "joined") toast(`${symbol.name} · ${targetName}에 넣었습니다`, undoOf(undo));
  return outcome;
}

export function putWatchSymbolAtEnd(list: Watchlist, symbol: WatchSymbol): PutOutcome {
  if (list.symbols.includes(symbol.code)) {
    requestWatchReveal(list.id, symbol.code);
    toast(`이미 ${list.name}에 있습니다`);
    return "already";
  }
  const groupId = defaultPutGroup(list);
  return groupId === null ? "missing" : putWatchSymbol(list, symbol, groupId);
}

export function putWatchSymbolAtPutTarget(symbol: WatchSymbol): PutOutcome {
  return putWatchSymbolAtEnd(resolveList(watchlists().lists, useSelectionStore.getState().putTarget?.listId), symbol);
}

export function putSymbolInNewWatchlist(listName: string, symbol: WatchSymbol): boolean {
  const listId = crypto.randomUUID();
  const firstGroupId = crypto.randomUUID();
  const cap = currentWatchlistSymbolCap();
  let limitHit = false;
  const edit = watchlists().editListsWithUndo((current) => {
    const created = createList(current, listId, listName, firstGroupId);
    if (created === null) return null;
    const put = putSymbol(created.at(-1)!, symbol.code, firstGroupId, null, cap, cap === null ? undefined : allWatchlistSymbols(current));
    if (put.outcome === "limit") {
      limitHit = true;
      return null;
    }
    if (put.outcome !== "added" && put.outcome !== "joined") return null;
    return [...created.slice(0, -1), put.list];
  });
  if (limitHit && cap !== null) {
    toast(watchlistCapToast(cap));
    return false;
  }
  if (edit === null) return false;
  toast(`${symbol.name} · '${listName}'에 넣었습니다`, undoOf(edit));
  return true;
}

export function toggleWatchList(listId: string, symbol: WatchSymbol): void {
  const list = listById(watchlists().lists, listId);
  if (!list) return;
  if (list.symbols.includes(symbol.code)) {
    const undo = undoOf(watchlists().removeFromListWithUndo(listId, symbol.code));
    if (!undo) return;
    const stillInOther = watchlists().lists.some((l) => l.id !== listId && l.symbols.includes(symbol.code));
    toast(stillInOther ? `${list.name}에서 뺐습니다: ${symbol.name}` : `관심종목에서 뺐습니다: ${symbol.name}`, undo);
    return;
  }
  const groupId = defaultPutGroup(list);
  if (groupId === null) return;
  const { outcome, undo, cap } = watchlists().put(listId, symbol.code, groupId);
  if (outcome === "limit" && cap !== null) toast(watchlistCapToast(cap));
  else if (outcome === "added" || outcome === "joined") toast(`${symbol.name} · ${list.name}에 넣었습니다`, undoOf(undo));
}

export function removeSymbolFromWatchlist(listId: string, symbol: WatchSymbol): boolean {
  const undo = undoOf(watchlists().removeFromListWithUndo(listId, symbol.code));
  if (!undo) return false;
  toast(`관심종목에서 뺐습니다: ${symbol.name}`, undo);
  return true;
}

export function removeSymbolFromAllWatchlists(symbol: WatchSymbol): void {
  const undo = undoOf(watchlists().editListsWithUndo((lists) =>
    lists.some((l) => l.symbols.includes(symbol.code)) ? lists.map((l) => removeSymbol(l, symbol.code)) : null));
  if (undo) toast(`관심종목에서 뺐습니다: ${symbol.name}`, undo);
}

export function removeWatchRow(list: Watchlist, row: WatchRowRef, name: string, wholeList = false): boolean {
  if (wholeList) return removeSymbolFromWatchlist(list.id, { code: row.code, name });
  const undo = undoOf(watchlists().removeRowWithUndo(list.id, row));
  if (!undo) return false;
  const stillInList = listById(watchlists().lists, list.id)?.groups.some((g) => g.symbols.includes(row.code)) ?? false;
  const place = list.groups.find((g) => g.id === row.groupId)?.name || "이 자리";
  toast(stillInList ? `${place}에서 뺐습니다: ${name}` : `관심종목에서 뺐습니다: ${name}`, undo);
  return true;
}

export function putPackInNewWatchlist(listName: string, pack: SymbolPack): boolean {
  const listId = crypto.randomUUID();
  const firstGroupId = crypto.randomUUID();
  const cap = currentWatchlistSymbolCap();
  let blocked = 0;
  let added = 0;
  const edit = watchlists().editListsWithUndo((current) => {
    const created = createList(current, listId, listName, firstGroupId);
    if (created === null) return null;
    const put = addWatchPackResult(created.at(-1)!, pack, firstGroupId, cap, cap === null ? undefined : allWatchlistSymbols(current));
    ({ added, blocked } = put);
    return added === 0 ? null : [...created.slice(0, -1), put.list];
  });
  if (edit === null) {
    if (blocked > 0 && cap !== null) toast(watchlistCapToast(cap));
    return false;
  }
  toast(
    blocked > 0 && cap !== null ? watchlistPartialAddToast(pack.name, added, blocked, cap) : `'${pack.name}' · '${listName}'에 넣었습니다`,
    undoOf(edit),
  );
  return true;
}

export function removePackFromWatchlist(listId: string, pack: SymbolPack): void {
  const undo = undoOf(watchlists().editWithUndo(listId, (list) => removeWatchPack(list, pack)));
  if (undo) toast(`관심종목에서 뺐습니다: ${pack.name}`, undo);
}

export function applyWatchPackToList(listId: string, pack: SymbolPack): void {
  const list = listById(watchlists().lists, listId);
  if (!list) return;
  const existing = list.groups.some((group) => group.name === pack.name);
  const { changed, groupId, added, blocked, cap, undo } = watchlists().applyWatchPack(listId, pack, crypto.randomUUID());
  if (!changed || groupId === null) {
    if (blocked > 0 && cap !== null) toast(watchlistCapToast(cap));
    else if (existing) toast(`${pack.name}에 이미 모두 있습니다`);
    return;
  }
  toast(
    blocked > 0 && cap !== null
      ? watchlistPartialAddToast(pack.name, added, blocked, cap)
      : `'${pack.name}' ${pack.codes.length.toLocaleString("ko-KR")}종목을 넣었습니다`,
    undoOf(undo),
  );
}

export function stepWatchRow(list: Watchlist, row: WatchRowRef, step: RowStep): WatchRowRef | null {
  const moved = moveRowInCell(list, row, step);
  if (moved === null) return null;
  watchlists().editWithUndo(list.id, () => moved.list);
  return moved.row;
}

export function reorderWatchRow(listId: string, row: WatchRowRef, before: SymbolCode | null): void {
  watchlists().moveBefore(listId, row, before);
}

export function dropWatchRow(fromListId: string, row: WatchRowRef, toListId: string, target: DropTarget, how: WatchRowDrop, name: string): boolean {
  return fromListId === toListId
    ? dropWatchRowInList(fromListId, row, target, how, name)
    : dropWatchRowIntoList(fromListId, row, toListId, target, how, name);
}

function dropWatchRowInList(listId: string, row: WatchRowRef, target: DropTarget, how: WatchRowDrop, name: string): boolean {
  const list = listById(watchlists().lists, listId);
  if (list === undefined || !("list" in dropRow(list, row, target, how))) return false;
  const place = list.groups.find((g) => g.id === target.groupId)?.name || null;
  const undo = undoOf(watchlists().dropRow(listId, row, target, how));
  toast(`${how === "copy" ? "복사했습니다" : "옮겼습니다"}: ${name}${place === null ? "" : ` → ${place}`}`, undo);
  return true;
}

const rowTransferToast = (how: WatchRowDrop, name: string, listName: string): string =>
  how === "move" ? `${name} · ${toward(listName)} 옮겼습니다` : `${name} · ${listName}에 넣었습니다`;

function dropWatchRowIntoList(fromListId: string, row: WatchRowRef, toListId: string, target: DropTarget, how: WatchRowDrop, name: string): boolean {
  const toList = listById(watchlists().lists, toListId);
  if (!toList) return false;
  let refusal: "already" | "missing" | null = null;
  const edit = watchlists().editListsWithUndo((lists) => {
    const result = dropRowAcrossLists(lists, fromListId, row, toListId, target.groupId, target.before, how);
    if (result.kind === "refused") {
      refusal = result.reason;
      return null;
    }
    return result.lists;
  });
  if (!edit) {
    if (refusal === "already") toast(`이미 ${toList.name}에 있습니다`);
    return false;
  }
  toast(rowTransferToast(how, name, toList.name), undoOf(edit));
  return true;
}

export function sendWatchRowToList(fromListId: string, row: WatchRowRef, toListId: string, how: WatchRowDrop, name: string): boolean {
  const { lists } = watchlists();
  const fromList = listById(lists, fromListId);
  const toList = listById(lists, toListId);
  if (!fromList || !toList || fromListId === toListId || !rowExists(fromList, row)) return false;
  if (toList.symbols.includes(row.code)) {
    if (how === "copy") {
      toast(`이미 ${toList.name}에 있습니다`);
      return false;
    }
    const edit = watchlists().removeRowWithUndo(fromListId, row);
    if (!edit) return false;
    toast(rowTransferToast("move", name, toList.name), undoOf(edit));
    return true;
  }
  const groupId = defaultPutGroup(toList);
  if (groupId === null) return false;
  return dropWatchRowIntoList(fromListId, row, toListId, { groupId, before: null }, how, name);
}

export function sendWatchRowToNewList(fromListId: string, row: WatchRowRef, listName: string, how: WatchRowDrop, name: string): boolean {
  const listId = crypto.randomUUID();
  const firstGroupId = crypto.randomUUID();
  let createdName = "";
  const edit = watchlists().editListsWithUndo((current) => {
    const created = createList(current, listId, listName, firstGroupId);
    const createdList = created?.at(-1);
    if (created === null || createdList === undefined) return null;
    const result = dropRowAcrossLists(created, fromListId, row, listId, firstGroupId, null, how);
    if (result.kind === "refused") return null;
    createdName = createdList.name;
    return result.lists;
  });
  if (edit === null) return false;
  toast(rowTransferToast(how, name, createdName), undoOf(edit));
  return true;
}

const memoPlaceName = (group: Pick<WatchGroup, "name" | "icon">): string =>
  group.name !== "" ? group.name : "메모";

function insertMemo(list: Watchlist, transform: (list: Watchlist, id: string) => Watchlist): { id: string; undo: ToastUndo | null } | null {
  const id = crypto.randomUUID();
  watchlists().setDraftMemo(id);
  const edit = watchlists().editWithUndo(list.id, (l) => transform(l, id));
  if (edit !== null) return { id, undo: undoOf(edit) };
  watchlists().setDraftMemo(null);
  if (list.groups.length >= MAX_WATCH_GROUPS) toast(MEMO_LIMIT);
  return null;
}

const initialMemoStyleFromLast = (): MemoInitialStyle => {
  const last = readLastMemoStyle();
  if (last.color === null) return {};
  return {
    color: last.color,
    opacity: last.opacity,
    effect: last.effect,
  };
};

const insertEmptyMemo = (list: Watchlist, place: MemoPlace, initial?: MemoInitialStyle) =>
  insertMemo(list, (l, id) => addMemo(l, id, place, [], initial));

export function insertMemoAboveRow(list: Watchlist, row: WatchRowRef): string | null {
  const initial = initialMemoStyleFromLast();
  const group = list.groups.find((g) => g.id === row.groupId);
  if (group !== undefined && list.groups[0]?.id === group.id && isPlainBlankMemo(group) && group.symbols[0] === row.code) {
    watchlists().setDraftMemo(group.id);
    if (initial.color !== undefined) {
      watchlists().editWithUndo(list.id, (l) =>
        editWatchMemo(l, group.id, {
          name: group.name,
          icon: group.icon,
          color: initial.color,
          opacity: initial.opacity,
          effect: initial.effect,
          iconTint: group.iconTint,
        }),
      );
    }
    return group.id;
  }
  const added = insertMemo(list, (l, id) => addMemoAboveRow(l, row, id, initial));
  return added?.id ?? null;
}

export function insertMemoAboveMemo(list: Watchlist, memoId: string): string | null {
  const added = insertEmptyMemo(list, { before: memoId }, initialMemoStyleFromLast());
  return added?.id ?? null;
}

export function insertMemoAtEnd(list: Watchlist): string | null {
  const last = list.groups.at(-1)?.id;
  const added = insertEmptyMemo(list, last === undefined ? null : { after: last }, initialMemoStyleFromLast());
  return added?.id ?? null;
}

export function editMemo(listId: string, memoId: string, content: MemoContent): void {
  watchlists().editMemo(listId, memoId, content);
}

function openSearchInto(listId: string, groupId: string, above?: string): void {
  useSelectionStore.getState().openSearch("watch", { listId, groupId, ...(above === undefined ? {} : { above }) });
}

function dropUnusedMemoAfterSearch(listId: string, groupId: string): void {
  const stop = useSelectionStore.subscribe(({ dialog }) => {
    if (dialog !== null) return;
    stop();
    const memo = listById(watchlists().lists, listId)?.groups.find((g) => g.id === groupId);
    if (memo !== undefined && memo.symbols.length === 0 && isPlainBlankMemo(memo)) watchlists().deleteGroup(listId, groupId);
  });
}

export function searchAboveRow(list: Watchlist, row: WatchRowRef, name: string): void {
  useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: row.groupId, before: row.code, above: name });
}

export function searchAboveMemo(list: Watchlist, memo: WatchGroup): void {
  const above = list.groups[list.groups.findIndex((g) => g.id === memo.id) - 1]?.id;
  if (above !== undefined) {
    openSearchInto(list.id, above, memoPlaceName(memo));
    return;
  }
  const added = insertEmptyMemo(list, { before: memo.id });
  if (added === null) return;
  watchlists().setDraftMemo(null);
  openSearchInto(list.id, added.id, memoPlaceName(memo));
  dropUnusedMemoAfterSearch(list.id, added.id);
}

export function searchAtEnd(list: Watchlist): void {
  const last = list.groups.at(-1)?.id;
  if (last !== undefined) {
    openSearchInto(list.id, last);
    return;
  }
  const added = insertEmptyMemo(list, null);
  if (added === null) return;
  watchlists().setDraftMemo(null);
  openSearchInto(list.id, added.id);
  dropUnusedMemoAfterSearch(list.id, added.id);
}

export function eraseMemo(list: Watchlist, memo: WatchGroup): void {
  const above = list.groups[list.groups.findIndex((g) => g.id === memo.id) - 1]?.id ?? null;
  const undo = undoOf(watchlists().editWithUndo(list.id, (l) => removeMemo(l, memo.id, above)));
  if (undo) toast(memo.symbols.length > 0 ? "지웠습니다. 종목은 그대로입니다" : "지웠습니다", undo);
}

export function dropVacantMemo(list: Watchlist, memoId: string): void {
  const { lists, setDraftMemo } = watchlists();
  setDraftMemo(null);
  const current = listById(lists, list.id);
  const at = current?.groups.findIndex((g) => g.id === memoId) ?? -1;
  const memo = current?.groups[at];
  if (current === undefined || memo === undefined || !isBlankMemo(memo)) return;
  if (at === 0 && memo.symbols.length === 0 && current.groups.length > 1) watchlists().deleteGroup(list.id, memoId);
  else watchlists().editWithUndo(list.id, (l) => foldBlankMemos(l));
}

export function moveMemoGroupToTop(list: Watchlist, memo: WatchGroup): void {
  const top = topMemoOf(list);
  if (top === undefined || top.id === memo.id) return;
  const undo = undoOf(watchlists().editWithUndo(list.id, (l) => moveGroupBefore(l, memo.id, top.id)));
  if (undo) toast("묶음을 맨 위로 옮겼습니다", undo);
}

export const topMemoOf = (list: Watchlist): WatchGroup | undefined => list.groups.find((group) => !isBlankMemo(group));

export function moveWatchRowToMemo(listId: string, row: WatchRowRef, memo: WatchGroup, name: string): boolean {
  const undo = undoOf(watchlists().dropRow(listId, row, { groupId: memo.id, before: null }, "move-merging"));
  if (undo === null) return false;
  toast(`${name} · ${toward(memoPlaceName(memo))} 옮겼습니다`, undo);
  return true;
}

export function moveMemoRow(list: Watchlist, memoId: string, before: MemoSpot): boolean {
  const moved = moveMemo(list, memoId, before, crypto.randomUUID());
  if (moved === null) return false;
  const undo = undoOf(watchlists().editWithUndo(list.id, () => moved));
  if (undo === null) return false;
  toast("메모를 옮겼습니다", undo);
  return true;
}

export function stepMemo(list: Watchlist, memo: WatchGroup, step: -1 | 1): boolean {
  const spot = memoSpotBy(list, memo.id, step);
  return spot !== undefined && moveMemoRow(list, memo.id, spot);
}

export function moveMemoToList(fromListId: string, groupId: string, toListId: string, beforeGroupId: string | null): boolean {
  const { lists } = watchlists();
  const toList = listById(lists, toListId);
  const group = listById(lists, fromListId)?.groups.find((candidate) => candidate.id === groupId);
  if (!toList || !group) return false;
  const fallbackGroupId = crypto.randomUUID();
  let refusal: "missing" | "limit" | null = null;
  const edit = watchlists().editListsWithUndo((current) => {
    const result = moveMemoAcrossLists(current, fromListId, groupId, toListId, beforeGroupId, fallbackGroupId);
    if (result.kind === "refused") {
      refusal = result.reason;
      return null;
    }
    return result.lists;
  });
  if (!edit) {
    if (refusal === "limit") toast(`${toList.name}에는 메모를 최대 ${MAX_WATCH_GROUPS}개까지 둘 수 있습니다`);
    return false;
  }
  toast(`'${group.name || "메모"}' · ${toward(toList.name)} 옮겼습니다`, undoOf(edit));
  return true;
}

export function createWatchlistInCell(
  windowId: WindowId,
  cell: number,
  rawName: string,
): { ok: true; list: Watchlist } | { ok: false; reason: WatchlistNameRefusal | "limit" } {
  const { lists } = watchlists();
  if (lists.length >= MAX_WATCHLISTS) return { ok: false, reason: "limit" };
  const checked = validateWatchlistName(lists, rawName);
  if (!checked.ok) return checked;
  const id = crypto.randomUUID();
  const firstGroupId = crypto.randomUUID();
  const edit = watchlists().editListsWithUndo((current) => createList(current, id, checked.name, firstGroupId));
  if (!edit) return { ok: false, reason: "limit" };
  const nextLists = watchlists().lists;
  const created = listById(nextLists, id)!;
  const grid = storedWatchGrid(windowId) ?? DEFAULT_WATCH_GRID;
  const restoreGrids = changeWatchGrids([{ windowId, next: assignCellSlot(grid, cell, id, nextLists.map((list) => list.id)) }]);
  toast(`'${created.name}' 목록을 만들었습니다`, undoOf(edit, restoreGrids));
  return { ok: true, list: created };
}

export function createWatchlistAsPutTarget(name: string): boolean {
  const listId = crypto.randomUUID();
  const firstGroupId = crypto.randomUUID();
  const edit = watchlists().editListsWithUndo((current) => createList(current, listId, name, firstGroupId));
  if (edit === null) return false;
  useSelectionStore.getState().setPutTarget({ listId, groupId: firstGroupId });
  return true;
}

export function renameWatchlist(
  listId: string,
  rawName: string,
): { ok: true } | { ok: false; reason: WatchlistNameRefusal | "missing" } {
  const { lists } = watchlists();
  const current = listById(lists, listId);
  if (!current) return { ok: false, reason: "missing" };
  const checked = validateWatchlistName(lists, rawName, listId);
  if (!checked.ok) return checked;
  if (current.name === checked.name) return { ok: true };
  const edit = watchlists().editListsWithUndo((all) => renameList(all, listId, checked.name));
  if (!edit) return { ok: false, reason: "missing" };
  toast(`목록 이름을 '${checked.name}'${toward(checked.name).slice(checked.name.length)} 바꿨습니다`, undoOf(edit));
  return { ok: true };
}

export function deleteWatchlist(listId: string): boolean {
  const { lists } = watchlists();
  if (lists.length <= 1) return false;
  const target = listById(lists, listId);
  if (!target) return false;
  const knownIds = lists.map((list) => list.id);
  const cleared = useLayoutStore.getState().layout.windows.flatMap((window): WatchGridChange[] => {
    if (window.kind !== "watchlist") return [];
    const grid = window.grid ?? DEFAULT_WATCH_GRID;
    return resolveCellSlots(grid, knownIds).includes(listId) ? [{ windowId: window.id, next: clearListFromGrid(grid, listId, knownIds) }] : [];
  });
  const edit = watchlists().editListsWithUndo((all) => deleteList(all, listId));
  if (!edit) return false;
  const restoreGrids = changeWatchGrids(cleared);
  toast(`'${target.name}' 목록을 지웠습니다`, undoOf(edit, restoreGrids));
  return true;
}
