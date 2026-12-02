import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { setCollapsed } from "./groupActions";
import { removalUndo } from "./removalUndo";

export function toggleWatchGroup(listId: string, groupId: string, groupName: string, code: SymbolCode, symbolName: string, included: boolean) {
  const store = useWatchlistStore.getState();
  const selection = useSelectionStore.getState();
  if (included) {
    const undo = removalUndo(store.removeRowWithUndo(listId, { code, groupId }));
    const updated = useWatchlistStore.getState().lists.find((l) => l.id === listId);
    const stillInGroup = updated?.groups.some((g) => g.symbols.includes(code)) ?? false;
    selection.showToast(
      stillInGroup ? `${groupName}에서 뺐습니다: ${symbolName}` : `${groupName}에서 뺐습니다 (그룹 없음에 유지): ${symbolName}`,
      undo ?? undefined,
    );
    return;
  }
  const { outcome, undo } = store.put(listId, code, groupId);
  if (outcome === "added" || outcome === "joined") {
    setCollapsed(groupId, false);
    selection.showToast(`${symbolName} · ${groupName}에 넣었습니다`, removalUndo(undo) ?? undefined);
  }
}

export function toggleWatchUngrouped(listId: string, listName: string, code: SymbolCode, symbolName: string, currentlyUngrouped: boolean) {
  const store = useWatchlistStore.getState();
  const selection = useSelectionStore.getState();
  if (currentlyUngrouped) {
    const undo = removalUndo(store.removeFromListWithUndo(listId, code));
    selection.showToast(`${listName}에서 뺐습니다: ${symbolName}`, undo ?? undefined);
    return;
  }
  const { outcome, undo } = store.put(listId, code, null);
  if (outcome === "added") {
    selection.showToast(`${listName}에 넣었습니다: ${symbolName}`, removalUndo(undo) ?? undefined);
  }
}

export function createWatchGroupWithSymbol(listId: string, groupName: string, code: SymbolCode, symbolName: string): boolean {
  const id = crypto.randomUUID();
  const { created, undo } = useWatchlistStore.getState().createGroupWithSymbols(listId, id, groupName, [code]);
  if (!created) return false;
  setCollapsed(id, false);
  useSelectionStore.getState().showToast(`${symbolName} · '${groupName}' 그룹에 넣었습니다`, removalUndo(undo) ?? undefined);
  return true;
}

export function removeSymbolFromWatchlist(listId: string, listName: string, code: SymbolCode, symbolName: string) {
  const undo = removalUndo(useWatchlistStore.getState().removeFromListWithUndo(listId, code));
  if (undo) useSelectionStore.getState().showToast(`${listName}에서 뺐습니다: ${symbolName}`, undo);
}

export function sendSymbolsToWatchGroup(listId: string, groupId: string | null, codes: readonly SymbolCode[]) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const targetName = groupId === null ? list.name : list.groups.find((g) => g.id === groupId)?.name;
  if (!targetName) return;
  const { added, undo } = store.putAll(listId, codes, groupId);
  const skipped = codes.length - added;
  if (added === 0) return useSelectionStore.getState().showToast(`${targetName}에 이미 모두 있습니다`);
  if (groupId !== null) setCollapsed(groupId, false);
  useSelectionStore.getState().showToast(
    `${targetName}에 ${added.toLocaleString("ko-KR")}종목을 넣었습니다${skipped > 0 ? ` (이미 있던 ${skipped.toLocaleString("ko-KR")}종목은 건너뜀)` : ""}`,
    removalUndo(undo) ?? undefined,
  );
}

export function sendSymbolsToNewWatchGroup(listId: string, name: string, codes: readonly SymbolCode[]) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const id = crypto.randomUUID();
  const { created, undo } = store.createGroupWithSymbols(listId, id, name, codes);
  if (!created) return;
  setCollapsed(id, false);
  useSelectionStore.getState().showToast(
    `'${name}' 그룹을 만들고 ${codes.length.toLocaleString("ko-KR")}종목을 넣었습니다`,
    removalUndo(undo) ?? undefined,
  );
}

export function sendSymbolsToNewWatchlist(name: string, codes: readonly SymbolCode[]) {
  const id = crypto.randomUUID();
  useWatchlistStore.getState().create(id, name);
  useUiStore.getState().setActiveWatchlist(id);
  sendSymbolsToWatchGroup(id, null, codes);
}
