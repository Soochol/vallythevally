import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast, watchlistPartialAddToast } from "../../vault-client/directFeedCopy";
import { setCollapsed } from "./groupActions";
import type { WatchPack } from "../../lib/watchPacks";
import { removalUndo } from "./removalUndo";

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
      stillInGroup ? `${group.name}에서 뺐습니다: ${symbolName}` : `관심종목에서 뺐습니다: ${symbolName}`,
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
    const targetName = list.groups.length > 1 ? group.name : list.name;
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
  useSelectionStore.getState().showToast(`${symbolName} · '${groupName}' 그룹에 넣었습니다`, removalUndo(undo) ?? undefined);
  return true;
}

export function removeSymbolFromWatchlist(listId: string, code: SymbolCode, symbolName: string) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((l) => l.id === listId);
  if (!list) return;
  const undo = removalUndo(store.removeFromListWithUndo(listId, code));
  if (undo) useSelectionStore.getState().showToast(`${list.name}에서 뺐습니다: ${symbolName}`, undo);
}

export function sendSymbolsToWatchGroup(listId: string, groupId: string, codes: readonly SymbolCode[]) {
  const uniqueCodes = [...new Set(codes)];
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const targetGroup = list.groups.find((g) => g.id === groupId);
  if (!targetGroup) return;
  const targetName = targetGroup.name;
  const { added, blocked, cap, undo } = store.putAll(listId, uniqueCodes, targetGroup.id);
  const skipped = uniqueCodes.length - added - blocked;
  if (added === 0) {
    useSelectionStore.getState().showToast(
      blocked > 0 && cap !== null ? watchlistCapToast(cap) : `${targetName}에 이미 모두 있습니다`,
    );
    return;
  }
  setCollapsed(targetGroup.id, false);
  if (blocked > 0 && cap !== null) {
    useSelectionStore.getState().showToast(
      watchlistPartialAddToast(targetName, added, blocked, cap),
      removalUndo(undo) ?? undefined,
    );
    return;
  }
  useSelectionStore.getState().showToast(
    `${targetName}에 ${added.toLocaleString("ko-KR")}종목을 넣었습니다${skipped > 0 ? ` (이미 있던 ${skipped.toLocaleString("ko-KR")}종목은 건너뜀)` : ""}`,
    removalUndo(undo) ?? undefined,
  );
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

export function sendSymbolsToNewWatchGroup(listId: string, name: string, codes: readonly SymbolCode[]) {
  const uniqueCodes = [...new Set(codes)];
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const id = crypto.randomUUID();
  const { created, added, blocked, cap, undo } = store.createGroupWithSymbols(listId, id, name, uniqueCodes);
  if (!created) {
    if (blocked > 0 && cap !== null) useSelectionStore.getState().showToast(watchlistCapToast(cap));
    return;
  }
  setCollapsed(id, false);
  useSelectionStore.getState().showToast(
    blocked > 0 && cap !== null
      ? watchlistPartialAddToast(name, added, blocked, cap)
      : `'${name}' 그룹을 만들고 ${added.toLocaleString("ko-KR")}종목을 넣었습니다`,
    removalUndo(undo) ?? undefined,
  );
}

export function sendSymbolsToNewWatchlist(name: string, codes: readonly SymbolCode[]) {
  const uniqueCodes = [...new Set(codes)];
  const id = crypto.randomUUID();
  const store = useWatchlistStore.getState();
  store.create(id, name);
  const created = useWatchlistStore.getState().lists.find((candidate) => candidate.id === id);
  if (!created) return;
  const { added, blocked, cap } = useWatchlistStore.getState().addAll(id, uniqueCodes);
  useUiStore.getState().setActiveWatchlist(id);
  useSelectionStore.getState().showToast(
    blocked > 0 && cap !== null
      ? watchlistPartialAddToast(created.name, added, blocked, cap)
      : `${created.name}에 ${added.toLocaleString("ko-KR")}종목을 넣었습니다`,
  );
}
