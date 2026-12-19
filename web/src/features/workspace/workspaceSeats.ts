import { useEffect, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { NO_WORKSPACE_SEATS, WANT_PRIORITY, type WorkspaceSeats } from "../../feed/seats";
import { kindSpec, type WindowId } from "../../layout/kinds";
import { DEFAULT_TAPE_GRID, shownSymbols } from "../../layout/windows/tapeMatrixConfig";
import { DEFAULT_WATCH_GRID, visibleCellSlots } from "../../layout/windows/watchGrid";
import { isIndexCode } from "../../lib/symbol";
import type { GroupSymbols } from "../../persist/groupSymbols";
import { useLayoutStore } from "../../stores/layout";
import { linkedWindowSymbol } from "../../stores/layoutLinks";
import type { EditableLayout, WindowState } from "../../stores/layoutModel";
import { keepWorkspaceSeats } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlists } from "../../stores/watchlist";

export function shownWatchlistSymbols(windows: readonly WindowState[], lists: readonly Watchlist[]): SymbolCode[] {
  const knownIds = lists.map((list) => list.id);
  const byId = new Map(lists.map((list) => [list.id, list]));
  const visible = new Set<SymbolCode>();
  for (const window of windows) {
    if (window.kind !== "watchlist") continue;
    for (const listId of visibleCellSlots(window.grid ?? DEFAULT_WATCH_GRID, knownIds)) {
      if (listId === null) continue;
      const list = byId.get(listId);
      if (!list) continue;
      for (const code of list.symbols) visible.add(code);
    }
  }
  return [...visible];
}

export function workspaceSeatsOf(layout: EditableLayout, activeCell: WindowId, groupSymbols: GroupSymbols, watched: readonly SymbolCode[]): WorkspaceSeats {
  const symbolsOf = (window: WindowState): readonly SymbolCode[] => {
    if (window.kind === "tape_matrix") return shownSymbols(window.grid ?? DEFAULT_TAPE_GRID);
    const symbol = linkedWindowSymbol(layout, window.id, activeCell, groupSymbols);
    return symbol === null || (window.kind !== "chart" && isIndexCode(symbol)) ? [] : [symbol];
  };
  return {
    windows: layout.windows.flatMap((window) => {
      const { seat } = kindSpec(window.kind);
      return seat === undefined ? [] : symbolsOf(window).map((symbol) => ({ symbol, priority: WANT_PRIORITY[seat] }));
    }),
    watched: layout.windows.some((window) => window.kind === "watchlist") ? watched : [],
  };
}

export function WorkspaceSeatKeeper() {
  const layout = useLayoutStore((s) => s.layout);
  const groupSymbols = useLayoutStore((s) => s.groupSymbols);
  const activeCell = useSelectionStore((s) => s.activeCell);
  const lists = useWatchlists();
  const watched = useMemo(() => shownWatchlistSymbols(layout.windows, lists), [layout.windows, lists]);
  const seats = useMemo(() => workspaceSeatsOf(layout, activeCell, groupSymbols, watched), [layout, activeCell, groupSymbols, watched]);
  useEffect(() => keepWorkspaceSeats(seats), [seats]);
  useEffect(() => () => keepWorkspaceSeats(NO_WORKSPACE_SEATS), []);
  return null;
}
