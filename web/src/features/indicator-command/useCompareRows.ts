import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolInfos, useSymbolSearch } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { allWatchlistSymbols } from "../../lib/watchlist";
import { useCell, useLayoutStore } from "../../stores/layout";
import { useWatchlists } from "../../stores/watchlist";
import { addButton } from "../indicator-dialog/compareForm";
import { searchList } from "../search/searchList";
import { executeCommand } from "./execute";

export type SymbolRow = { kind: "symbol"; key: string; info: SymbolInfo; on: boolean; reason: string | null };

export function useCompareRows(cellId: WindowId, query: string, comparing: boolean) {
  const cell = useCell(cellId);
  const settings = cell.chartSettings;
  const queryClient = useQueryClient();
  const search = useSymbolSearch(comparing ? query : "");
  const watchlists = useWatchlists();
  const watchCodes = useMemo(() => [...allWatchlistSymbols(watchlists)], [watchlists]);
  const watch = useSymbolInfos(watchCodes);
  const compared = useSymbolInfos(settings.compare);
  const symbols = searchList(query, { watch, recent: [] }, search.data);

  const rows = useMemo(() => {
    if (!comparing) return [];
    const listed = new Set<string>();
    const out: SymbolRow[] = [];
    const push = (info: SymbolInfo) => {
      if (listed.has(info.code) || info.code === cell.symbol) return;
      listed.add(info.code);
      const on = settings.compare.includes(info.code);
      out.push({ kind: "symbol", key: `symbol:${info.code}`, info, on, reason: on ? null : addButton(settings, info, cell.symbol).reason });
    };
    if (query === "") for (const info of compared) push(info);
    for (const { info } of symbols.rows) push(info);
    return out;
  }, [comparing, settings, query, compared, symbols.rows, cell.symbol]);

  const toggle = (row: SymbolRow) => {
    if (row.on) return useLayoutStore.getState().removeCompare(cellId, row.info.code);
    if (row.reason !== null || !symbols.selectable && query !== "") return;
    if (executeCommand(cellId, { kind: "compare", code: row.info.code })) queryClient.setQueryData(["symbol", row.info.code], row.info);
  };

  return { rows, symbols, search, toggle };
}
