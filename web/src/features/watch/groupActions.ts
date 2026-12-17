import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { nextGroupName, type PutOutcome, type WatchRowRef, WATCHLIST_TITLE } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast } from "../../vault-client/directFeedCopy";
import { removalUndo } from "./removalUndo";

export interface GroupNaming {
  naming: string | null;
  onNaming(id: string | null): void;
}

export function setCollapsed(id: string, collapsed: boolean) {
  const known = useWatchlistStore.getState().lists.flatMap((l) => l.groups.map((g) => g.id));
  useUiStore.getState().setWatchGroupCollapsed(id, collapsed, known);
}

function openNewGroup(list: Watchlist, onNaming: GroupNaming["onNaming"], apply: (id: string, name: string) => void) {
  const id = crypto.randomUUID();
  apply(id, nextGroupName(list));
  onNaming(id);
}

export function startGroup(list: Watchlist, onNaming: GroupNaming["onNaming"], codes?: readonly SymbolCode[]) {
  openNewGroup(list, onNaming, (id, name) => useWatchlistStore.getState().createGroup(list.id, id, name, codes));
}

export function startGroupWithSymbol(list: Watchlist, onNaming: GroupNaming["onNaming"], code: SymbolCode) {
  const id = crypto.randomUUID();
  const { added, blocked, cap } = useWatchlistStore.getState().addToNewGroup(list.id, code, id, nextGroupName(list));
  if (blocked && cap !== null) {
    useSelectionStore.getState().showToast(watchlistCapToast(cap));
    return;
  }
  if (added) onNaming(id);
}

export function startGroupByMove(list: Watchlist, onNaming: GroupNaming["onNaming"], row: WatchRowRef) {
  openNewGroup(list, onNaming, (id, name) => useWatchlistStore.getState().moveToNewGroup(list.id, row, id, name));
}

export function putSymbolWithToast(
  list: Watchlist,
  symbol: { readonly code: SymbolCode; readonly name: string },
  groupId: string,
  before: SymbolCode | null = null,
): PutOutcome {
  const targetGroup = list.groups.find((g) => g.id === groupId);
  if (targetGroup === undefined) return "missing";
  const targetName = list.groups.length > 1 ? targetGroup.name : WATCHLIST_TITLE;
  const { outcome, undo, cap } = useWatchlistStore.getState().put(list.id, symbol.code, targetGroup.id, before);
  const selection = useSelectionStore.getState();
  if (outcome === "already") selection.showToast(`이미 ${targetName}에 있습니다`);
  else if (outcome === "limit" && cap !== null) selection.showToast(watchlistCapToast(cap));
  else if (outcome === "added" || outcome === "joined") {
    selection.showToast(`${symbol.name} · ${targetName}에 넣었습니다`, removalUndo(undo) ?? undefined);
  }
  return outcome;
}
