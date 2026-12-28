import { useCallback, useEffect, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { jumpCellToDate } from "./jumpDateAction";

export function useChartDateJump(cellId: WindowId, symbol: SymbolCode, chartReady: boolean): (date: KstDate) => void {
  const [waiting, setWaiting] = useState<{ readonly symbol: SymbolCode; readonly date: KstDate } | null>(null);

  useEffect(() => {
    if (waiting === null || (waiting.symbol === symbol && !chartReady)) return;
    setWaiting(null);
    if (waiting.symbol === symbol) queueMicrotask(() => void jumpCellToDate(cellId, waiting.date));
  }, [waiting, symbol, chartReady, cellId]);

  return useCallback((date: KstDate) => setWaiting({ symbol, date }), [symbol]);
}
