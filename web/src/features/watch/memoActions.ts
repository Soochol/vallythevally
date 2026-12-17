import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { addMemo, addMemoAboveRow, isPlainBlankMemo, MAX_WATCH_GROUPS, type MemoPlace, type MemoSpot, memoSpotBy, moveMemo, removeMemo, type WatchRowRef } from "../../lib/watchlist";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { removalUndo } from "./removalUndo";

export const MEMO_LIMIT = `빈칸/메모는 ${MAX_WATCH_GROUPS}개까지입니다`;

export const memoPlaceName = (group: Pick<WatchGroup, "name" | "icon">): string =>
  group.name !== "" ? group.name : group.icon === undefined ? "빈칸" : "메모";

const groupIdsOf = (list: Watchlist): readonly string[] => list.groups.map((g) => g.id);

const toast = (text: string, undo?: ToastUndo | null) => useSelectionStore.getState().showToast(text, undo ?? undefined);

function insertMemo(list: Watchlist, transform: (list: Watchlist, id: string) => Watchlist): { id: string; undo: ToastUndo | null } | null {
  const id = crypto.randomUUID();
  const undo = useWatchlistStore.getState().editWithUndo(list.id, (l) => transform(l, id));
  if (undo !== null) return { id, undo: removalUndo(undo) };
  if (list.groups.length >= MAX_WATCH_GROUPS) toast(MEMO_LIMIT);
  return null;
}

export function insertMemoAboveRow(list: Watchlist, row: WatchRowRef): string | null {
  const group = list.groups.find((g) => g.id === row.groupId);
  if (group !== undefined && list.groups[0]?.id === group.id && isPlainBlankMemo(group) && group.symbols[0] === row.code) return group.id;
  const added = insertMemo(list, (l, id) => addMemoAboveRow(l, row, id));
  if (added === null) return null;
  toast("빈칸을 넣었습니다", added.undo);
  return added.id;
}

function insertEmptyMemo(list: Watchlist, place: MemoPlace): { id: string; undo: ToastUndo | null } | null {
  return insertMemo(list, (l, id) => addMemo(l, id, place));
}

export function insertMemoAboveMemo(list: Watchlist, memoId: string): string | null {
  const added = insertEmptyMemo(list, { before: memoId });
  if (added !== null) toast("빈칸을 넣었습니다", added.undo);
  return added?.id ?? null;
}

export function insertMemoAtEnd(list: Watchlist): string | null {
  const last = list.groups.at(-1)?.id;
  const added = insertEmptyMemo(list, last === undefined ? null : { after: last });
  if (added !== null) toast("빈칸을 넣었습니다", added.undo);
  return added?.id ?? null;
}

function openSearchInto(listId: string, groupId: string, above?: string): void {
  useSelectionStore.getState().openSearch("watch", { listId, groupId, ...(above === undefined ? {} : { above }) });
}

function dropUnusedMemoAfterSearch(listId: string, groupId: string): void {
  const stop = useSelectionStore.subscribe(({ dialog }) => {
    if (dialog !== null) return;
    stop();
    const list = useWatchlistStore.getState().lists.find((l) => l.id === listId);
    const memo = list?.groups.find((g) => g.id === groupId);
    if (memo !== undefined && memo.symbols.length === 0 && isPlainBlankMemo(memo)) useWatchlistStore.getState().deleteGroup(listId, groupId);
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
  openSearchInto(list.id, added.id);
  dropUnusedMemoAfterSearch(list.id, added.id);
}

export function eraseMemo(list: Watchlist, memo: WatchGroup): void {
  const above = list.groups[list.groups.findIndex((g) => g.id === memo.id) - 1]?.id ?? null;
  const undo = removalUndo(useWatchlistStore.getState().editWithUndo(list.id, (l) => removeMemo(l, memo.id, above)));
  if (undo) toast(memo.symbols.length > 0 ? "지웠습니다. 종목은 그대로입니다" : "지웠습니다", undo);
}

export function dropVacantMemo(list: Watchlist, memoId: string): void {
  const memo = list.groups.find((g) => g.id === memoId);
  if (memo === undefined || list.groups[0]?.id !== memoId || list.groups.length < 2 || memo.symbols.length > 0 || !isPlainBlankMemo(memo)) return;
  useWatchlistStore.getState().deleteGroup(list.id, memoId);
}

export function moveMemoRow(list: Watchlist, memoId: string, before: MemoSpot): boolean {
  const moved = moveMemo(list, groupIdsOf(list), memoId, before, crypto.randomUUID());
  if (moved === null) return false;
  const undoList = removalUndo(useWatchlistStore.getState().editWithUndo(list.id, () => moved.list));
  if (undoList === null) return false;
  toast("메모를 옮겼습니다", undoList);
  return true;
}

export function stepMemo(list: Watchlist, memo: WatchGroup, step: -1 | 1): boolean {
  const spot = memoSpotBy(list, groupIdsOf(list), memo.id, step);
  return spot !== undefined && moveMemoRow(list, memo.id, spot);
}
