import type { SymbolCode } from "../../api/generated/SymbolCode";
import { defaultPutGroup, removeSymbol, WATCHLIST_TITLE } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast, watchlistPartialAddToast } from "../../vault-client/directFeedCopy";
import { setCollapsed } from "./groupActions";
import type { WatchPack } from "../../lib/watchPacks";
import { removalUndo } from "./removalUndo";

export function toggleWatchList(listId: string, code: SymbolCode, symbolName: string) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((l) => l.id === listId);
  if (!list) return;
  const selection = useSelectionStore.getState();
  if (list.symbols.includes(code)) {
    const undo = removalUndo(store.removeFromListWithUndo(listId, code));
    if (!undo) return;
    const stillInOther = useWatchlistStore.getState().lists.some((l) => l.id !== listId && l.symbols.includes(code));
    selection.showToast(
      stillInOther ? `${list.name}에서 뺐습니다: ${symbolName}` : `관심종목에서 뺐습니다: ${symbolName}`,
      undo,
    );
    return;
  }
  const groupId = defaultPutGroup(list);
  if (groupId === null) return;
  const { outcome, undo, cap } = store.put(listId, code, groupId);
  if (outcome === "limit" && cap !== null) {
    selection.showToast(watchlistCapToast(cap));
    return;
  }
  if (outcome === "added" || outcome === "joined") {
    setCollapsed(groupId, false);
    selection.showToast(`${symbolName} · ${list.name}에 넣었습니다`, removalUndo(undo) ?? undefined);
  }
}

export function removeSymbolFromAllWatchlists(code: SymbolCode, symbolName: string) {
  const store = useWatchlistStore.getState();
  const removal = store.editListsWithUndo((lists) => {
    if (!lists.some((l) => l.symbols.includes(code))) return null;
    return lists.map((l) => removeSymbol(l, code));
  });
  const undo = removalUndo(removal);
  if (undo) useSelectionStore.getState().showToast(`관심종목에서 뺐습니다: ${symbolName}`, undo);
}

export function toggleWatchGroup(listId: string, groupId: string, code: SymbolCode, symbolName: string) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((l) => l.id === listId);
  const group = list?.groups.find((g) => g.id === groupId);
  if (!list || !group) return;
  const selection = useSelectionStore.getState();
  if (group.symbols.includes(code)) {
    const undo = removalUndo(store.removeRowWithUndo(listId, { code, groupId }));
    if (!undo) return;
    const updated = useWatchlistStore.getState().lists.find((l) => l.id === listId);
    const stillInGroup = updated?.groups.some((g) => g.symbols.includes(code)) ?? false;
    selection.showToast(
      stillInGroup ? `${group.name || "이 자리"}에서 뺐습니다: ${symbolName}` : `관심종목에서 뺐습니다: ${symbolName}`,
      undo,
    );
    return;
  }
  const { outcome, undo, cap } = store.put(listId, code, groupId);
  if (outcome === "limit" && cap !== null) {
    selection.showToast(watchlistCapToast(cap));
    return;
  }
  if (outcome === "added" || outcome === "joined") {
    setCollapsed(groupId, false);
    const targetName = group.name || WATCHLIST_TITLE;
    selection.showToast(`${symbolName} · ${targetName}에 넣었습니다`, removalUndo(undo) ?? undefined);
  }
}

export function createWatchGroupWithSymbol(listId: string, groupName: string, code: SymbolCode, symbolName: string): boolean {
  const id = crypto.randomUUID();
  const { created, blocked, cap, undo } = useWatchlistStore.getState().createGroupWithSymbols(listId, id, groupName, [code]);
  if (!created) {
    if (blocked > 0 && cap !== null) useSelectionStore.getState().showToast(watchlistCapToast(cap));
    return false;
  }
  setCollapsed(id, false);
  useSelectionStore.getState().showToast(`${symbolName} · '${groupName}'에 넣었습니다`, removalUndo(undo) ?? undefined);
  return true;
}

export function removeSymbolFromWatchlist(listId: string, code: SymbolCode, symbolName: string): boolean {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((l) => l.id === listId);
  if (!list) return false;
  const undo = removalUndo(store.removeFromListWithUndo(listId, code));
  if (!undo) return false;
  useSelectionStore.getState().showToast(`관심종목에서 뺐습니다: ${symbolName}`, undo);
  return true;
}

export function applyWatchPackToList(listId: string, pack: WatchPack) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const existing = list.groups.find((group) => group.name === pack.name);
  const { changed, groupId, added, blocked, cap, undo } = store.applyWatchPack(listId, pack, crypto.randomUUID());
  if (!changed || groupId === null) {
    if (blocked > 0 && cap !== null) useSelectionStore.getState().showToast(watchlistCapToast(cap));
    else if (existing) useSelectionStore.getState().showToast(`${pack.name}에 이미 모두 있습니다`);
    return;
  }
  setCollapsed(groupId, false);
  useSelectionStore.getState().showToast(
    blocked > 0 && cap !== null
      ? watchlistPartialAddToast(pack.name, added, blocked, cap)
      : `'${pack.name}' ${pack.codes.length.toLocaleString("ko-KR")}종목을 넣었습니다`,
    removalUndo(undo) ?? undefined,
  );
}
