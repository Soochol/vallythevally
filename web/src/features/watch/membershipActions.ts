import type { SymbolCode } from "../../api/generated/SymbolCode";
import { defaultPutGroup } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { setCollapsed } from "./groupActions";
import type { WatchPack } from "./packs";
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
  const { outcome, undo } = store.put(listId, code, groupId);
  if (outcome === "added" || outcome === "joined") {
    setCollapsed(groupId, false);
    selection.showToast(`${symbolName} · ${group.name}에 넣었습니다`, removalUndo(undo) ?? undefined);
  }
}

export function toggleWatchUngrouped(listId: string, code: SymbolCode, symbolName: string) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((l) => l.id === listId);
  if (!list) return;
  const inAnyGroup = list.groups.some((g) => g.symbols.includes(code));
  if (inAnyGroup) return;
  const selection = useSelectionStore.getState();
  if (list.symbols.includes(code)) {
    const undo = removalUndo(store.removeFromListWithUndo(listId, code));
    if (undo) selection.showToast(`${list.name}에서 뺐습니다: ${symbolName}`, undo);
    return;
  }
  const { outcome, undo } = store.put(listId, code, null);
  if (outcome === "added") {
    selection.showToast(`${list.name}에 넣었습니다: ${symbolName}`, removalUndo(undo) ?? undefined);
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

export function removeSymbolFromWatchlist(listId: string, code: SymbolCode, symbolName: string) {
  const store = useWatchlistStore.getState();
  const list = store.lists.find((l) => l.id === listId);
  if (!list) return;
  const undo = removalUndo(store.removeFromListWithUndo(listId, code));
  if (undo) useSelectionStore.getState().showToast(`${list.name}에서 뺐습니다: ${symbolName}`, undo);
}

export function sendSymbolsToWatchGroup(listId: string, groupId: string | null, codes: readonly SymbolCode[]) {
  const uniqueCodes = [...new Set(codes)];
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const resolvedId = groupId === null ? defaultPutGroup(list) : groupId;
  const targetGroup = resolvedId === null ? undefined : list.groups.find((g) => g.id === resolvedId);
  if (!targetGroup) return;
  const targetName = groupId === null ? list.name : targetGroup.name;
  const { added, undo } = store.putAll(listId, uniqueCodes, targetGroup.id);
  const skipped = uniqueCodes.length - added;
  if (added === 0) return useSelectionStore.getState().showToast(`${targetName}에 이미 모두 있습니다`);
  setCollapsed(targetGroup.id, false);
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
  const { changed, groupId, undo } = store.applyWatchPack(listId, pack, crypto.randomUUID());
  if (!changed || groupId === null) {
    if (existing) useSelectionStore.getState().showToast(`${pack.name}에 이미 모두 있습니다`);
    return;
  }
  setCollapsed(groupId, false);
  useSelectionStore.getState().showToast(
    `'${pack.name}' ${pack.codes.length.toLocaleString("ko-KR")}종목을 넣었습니다`,
    removalUndo(undo) ?? undefined,
  );
}

export function sendSymbolsToNewWatchGroup(listId: string, name: string, codes: readonly SymbolCode[]) {
  const uniqueCodes = [...new Set(codes)];
  const store = useWatchlistStore.getState();
  const list = store.lists.find((candidate) => candidate.id === listId);
  if (!list) return;
  const id = crypto.randomUUID();
  const { created, undo } = store.createGroupWithSymbols(listId, id, name, uniqueCodes);
  if (!created) return;
  setCollapsed(id, false);
  useSelectionStore.getState().showToast(
    `'${name}' 그룹을 만들고 ${uniqueCodes.length.toLocaleString("ko-KR")}종목을 넣었습니다`,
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
  useWatchlistStore.getState().addAll(id, uniqueCodes);
  useUiStore.getState().setActiveWatchlist(id);
  useSelectionStore.getState().showToast(`${created.name}에 ${uniqueCodes.length.toLocaleString("ko-KR")}종목을 넣었습니다`);
}
