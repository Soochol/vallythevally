import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { WindowId } from "../../layout/kinds";
import { rowKey, type WatchRowRef } from "../../lib/watchlist";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import type { RowPreviewStore } from "./watchKeys";

export function openWatchSymbol(sender: WindowId | null, row: WatchRowRef, symbol: SymbolInfo | { readonly code: SymbolCode }, selection: RowPreviewStore): void {
  const layoutStore = useLayoutStore.getState();
  const senderWindow = sender === null ? undefined : layoutStore.layout.windows.find((w) => w.id === sender);
  if (senderWindow && senderWindow.link === null) selection.set(rowKey(row));
  const cellId = useSelectionStore.getState().activeCell;
  const { notice } = layoutStore.sendSymbol(sender, cellId, symbol);
  if (notice) useSelectionStore.getState().showToast(notice);
}
