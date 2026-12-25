import { useMemo } from "react";
import { useEtfStock } from "../../../api/etf";
import type { SymbolInfo } from "../../../api/generated/SymbolInfo";
import { useSymbolSearch } from "../../../api/queries";
import { isEtfOrEtn, isStockCode } from "../../../lib/symbol";

export interface StockHoldersSearch {
  readonly stock: Pick<SymbolInfo, "code" | "name"> | null;
  readonly heldBps: ReadonlyMap<string, number> | null;
  readonly failed: boolean;
  readonly waiting: boolean;
  readonly retry: () => void;
}

export function useStockHolders(stockName: string | null): StockHoldersSearch {
  const search = useSymbolSearch(stockName ?? "");
  const searched = search.data?.q === stockName ? search.data.rows : null;
  const stock = stockName === null ? null : (searched?.find((row) => isStockCode(row.code) && !isEtfOrEtn(row.kind)) ?? null);
  const holders = useEtfStock(stock?.code ?? null);
  const heldBps = useMemo(() => (stock === null || holders.data === undefined ? null : new Map(holders.data.holders.map((holder) => [holder.fund.code, holder.weightBps]))), [stock, holders.data]);
  const failed = stockName !== null && (search.isError || holders.isError);
  return {
    stock,
    heldBps,
    failed,
    waiting: stockName !== null && !failed && (searched === null || (stock !== null && holders.data === undefined)),
    retry: () => void (search.isError ? search.refetch() : holders.refetch()),
  };
}
