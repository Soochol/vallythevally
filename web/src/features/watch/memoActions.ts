import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import { addMemo, addMemoAboveRow, isBlankMemo, MAX_WATCH_GROUPS, type MemoPlace, type MemoSpot, memoSpotBy, moveGroupBefore, moveMemo, removeMemo, type WatchRowRef } from "../../lib/watchlist";
import { undoUntilLayoutChanges } from "../../stores/layoutUndo";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { setCollapsed } from "./groupActions";
import { removalUndo } from "./removalUndo";
import { arrangeWatchCell, placeNewWatchGroup, settleWatchGrid } from "./watchGridActions";

export const MEMO_LIMIT = `빈칸/메모는 ${MAX_WATCH_GROUPS}개까지입니다`;

export const memoPlaceName = (group: Pick<WatchGroup, "name" | "icon">): string =>
  group.name !== "" ? group.name : group.icon === undefined ? "빈칸" : "메모";

export interface WatchCellRef {
  readonly window: WindowId | null;
  readonly cell: number;
  readonly ids: readonly string[];
}

const toast = (text: string, undo?: ToastUndo | null) => useSelectionStore.getState().showToast(text, undo ?? undefined);

function insertMemo(list: Watchlist, at: WatchCellRef, transform: (list: Watchlist, id: string) => Watchlist): { id: string; undo: ToastUndo | null } | null {
  if (at.window !== null) settleWatchGrid(at.window, list);
  const id = crypto.randomUUID();
  const undo = useWatchlistStore.getState().editWithUndo(list.id, (l) => transform(l, id));
  if (undo !== null) return { id, undo: removalUndo(undo) };
  if (list.groups.length >= MAX_WATCH_GROUPS) toast(MEMO_LIMIT);
  return null;
}

export function insertMemoAboveRow(list: Watchlist, at: WatchCellRef, row: WatchRowRef): string | null {
  const group = list.groups.find((g) => g.id === row.groupId);
  if (group !== undefined && at.ids[0] === group.id && isBlankMemo(group) && group.symbols[0] === row.code) return group.id;
  const added = insertMemo(list, at, (l, id) => addMemoAboveRow(l, row, id));
  if (added === null) return null;
  toast("빈칸을 넣었습니다", added.undo);
  return added.id;
}

function insertEmptyMemo(list: Watchlist, at: WatchCellRef, place: MemoPlace, before: string | null): { id: string; undo: ToastUndo | null } | null {
  const added = insertMemo(list, at, (l, id) => addMemo(l, id, place));
  if (added !== null && at.window !== null) placeNewWatchGroup(at.window, list.id, added.id, at.cell, before);
  return added;
}

export function insertMemoAboveMemo(list: Watchlist, at: WatchCellRef, memoId: string): string | null {
  const added = insertEmptyMemo(list, at, { before: memoId }, memoId);
  if (added !== null) toast("빈칸을 넣었습니다", added.undo);
  return added?.id ?? null;
}

const endOfCell = ({ ids }: WatchCellRef): MemoPlace => (ids.length === 0 ? null : { after: ids.at(-1)! });

export function insertMemoAtEnd(list: Watchlist, at: WatchCellRef): string | null {
  const added = insertEmptyMemo(list, at, endOfCell(at), null);
  if (added !== null) toast("빈칸을 넣었습니다", added.undo);
  return added?.id ?? null;
}

function openSearchInto(listId: string, groupId: string, above?: string): void {
  setCollapsed(groupId, false);
  useSelectionStore.getState().openSearch("watch", { listId, groupId, ...(above === undefined ? {} : { above }) });
}

function dropUnusedMemoAfterSearch(listId: string, groupId: string): void {
  const stop = useSelectionStore.subscribe(({ dialog }) => {
    if (dialog !== null) return;
    stop();
    const list = useWatchlistStore.getState().lists.find((l) => l.id === listId);
    const memo = list?.groups.find((g) => g.id === groupId);
    if (memo !== undefined && memo.symbols.length === 0 && isBlankMemo(memo)) useWatchlistStore.getState().deleteGroup(listId, groupId);
  });
}

export function searchAboveRow(list: Watchlist, row: WatchRowRef, name: string): void {
  useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: row.groupId, before: row.code, above: name });
}

export function searchAboveMemo(list: Watchlist, at: WatchCellRef, memo: WatchGroup): void {
  const above = at.ids[at.ids.indexOf(memo.id) - 1];
  if (above !== undefined) {
    openSearchInto(list.id, above, memoPlaceName(memo));
    return;
  }
  const added = insertEmptyMemo(list, at, { before: memo.id }, memo.id);
  if (added === null) return;
  openSearchInto(list.id, added.id, memoPlaceName(memo));
  dropUnusedMemoAfterSearch(list.id, added.id);
}

export function searchAtEnd(list: Watchlist, at: WatchCellRef): void {
  const last = at.ids.at(-1);
  if (last !== undefined) {
    openSearchInto(list.id, last);
    return;
  }
  const added = insertEmptyMemo(list, at, null, null);
  if (added === null) return;
  openSearchInto(list.id, added.id);
  dropUnusedMemoAfterSearch(list.id, added.id);
}

export function eraseMemo(list: Watchlist, at: WatchCellRef, memo: WatchGroup): void {
  const above = at.ids[at.ids.indexOf(memo.id) - 1] ?? null;
  if (at.window !== null) settleWatchGrid(at.window, list);
  const undo = removalUndo(useWatchlistStore.getState().editWithUndo(list.id, (l) => removeMemo(l, memo.id, above)));
  setCollapsed(above ?? memo.id, false);
  if (undo) toast(memo.symbols.length > 0 ? "지웠습니다. 종목은 그대로입니다" : "지웠습니다", undo);
}

export function dropVacantMemo(list: Watchlist, ids: readonly string[], memoId: string): void {
  const memo = list.groups.find((g) => g.id === memoId);
  if (memo === undefined || ids[0] !== memoId || ids.length < 2 || memo.symbols.length > 0 || !isBlankMemo(memo)) return;
  useWatchlistStore.getState().deleteGroup(list.id, memoId);
}

export function moveMemoRow(list: Watchlist, at: WatchCellRef, folded: readonly string[], memoId: string, before: MemoSpot): boolean {
  const moved = moveMemo(list, at.ids, folded, memoId, before, crypto.randomUUID());
  if (moved === null) return false;
  if (at.window !== null) settleWatchGrid(at.window, list);
  const undoList = removalUndo(useWatchlistStore.getState().editWithUndo(list.id, () => moved.list));
  const undoGrid = at.window === null ? null : arrangeWatchCell(at.window, moved.list, at.cell, moved.cell);
  if (undoList === null) return false;
  for (const id of folded) {
    const count = (l: Watchlist) => l.groups.find((g) => g.id === id)?.symbols.length ?? 0;
    if (count(moved.list) > count(list)) setCollapsed(id, false);
  }
  toast("메모를 옮겼습니다", {
    ...undoList,
    run: () => {
      undoGrid?.();
      undoList.run();
    },
  });
  return true;
}

function moveFoldedMemo(list: Watchlist, at: WatchCellRef, memo: WatchGroup, step: -1 | 1): boolean {
  const index = at.ids.indexOf(memo.id);
  const neighbor = list.groups.find((g) => g.id === at.ids[index + step]);
  if (neighbor === undefined) return false;
  if (index + step === 0 && isBlankMemo(neighbor) && neighbor.symbols.length === 0) return false;
  const ids = at.ids.with(index, neighbor.id).with(index + step, memo.id);
  if (at.window !== null) settleWatchGrid(at.window, list);
  const undoGrid = at.window === null ? null : arrangeWatchCell(at.window, list, at.cell, ids);
  if (undoGrid !== null) {
    toast("메모를 옮겼습니다", undoUntilLayoutChanges(undoGrid));
    return true;
  }
  const undo = removalUndo(useWatchlistStore.getState().editWithUndo(list.id, (l) => moveGroupBefore(l, memo.id, ids[index + step + 1] ?? null)));
  if (undo === null) return false;
  toast("메모를 옮겼습니다", undo);
  return true;
}

export function stepMemo(list: Watchlist, at: WatchCellRef, folded: readonly string[], memo: WatchGroup, step: -1 | 1): boolean {
  if (folded.includes(memo.id)) return moveFoldedMemo(list, at, memo, step);
  const spot = memoSpotBy(list, at.ids, folded, memo.id, step);
  return spot !== undefined && moveMemoRow(list, at, folded, memo.id, spot);
}
