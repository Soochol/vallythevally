import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { type PutOutcome, WATCHLIST_TITLE } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast } from "../../vault-client/directFeedCopy";
import { removalUndo } from "./removalUndo";

export function setCollapsed(id: string, collapsed: boolean) {
  const known = useWatchlistStore.getState().lists.flatMap((l) => l.groups.map((g) => g.id));
  useUiStore.getState().setWatchGroupCollapsed(id, collapsed, known);
}

export function putSymbolInNewMemo(list: Watchlist, symbol: { readonly code: SymbolCode; readonly name: string }): string | null {
  const id = crypto.randomUUID();
  const { created, blocked, cap, undo } = useWatchlistStore.getState().createGroupWithSymbols(list.id, id, "", [symbol.code]);
  if (created) {
    useSelectionStore.getState().showToast(`${symbol.name} · ${WATCHLIST_TITLE}에 넣었습니다`, removalUndo(undo) ?? undefined);
    return id;
  }
  if (blocked > 0 && cap !== null) useSelectionStore.getState().showToast(watchlistCapToast(cap));
  return null;
}

export function putSymbolWithToast(
  list: Watchlist,
  symbol: { readonly code: SymbolCode; readonly name: string },
  groupId: string,
  before: SymbolCode | null = null,
  above?: string,
): PutOutcome {
  const targetGroup = list.groups.find((g) => g.id === groupId);
  if (targetGroup === undefined) return "missing";
  const targetName = above !== undefined ? `${above} 위` : targetGroup.name || WATCHLIST_TITLE;
  const { outcome, undo, cap } = useWatchlistStore.getState().put(list.id, symbol.code, targetGroup.id, before);
  const selection = useSelectionStore.getState();
  if (outcome === "already") selection.showToast(`이미 ${targetName}에 있습니다`);
  else if (outcome === "limit" && cap !== null) selection.showToast(watchlistCapToast(cap));
  else if (outcome === "added" || outcome === "joined") {
    selection.showToast(`${symbol.name} · ${targetName}에 넣었습니다`, removalUndo(undo) ?? undefined);
  }
  return outcome;
}
