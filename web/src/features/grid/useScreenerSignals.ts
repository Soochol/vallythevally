import { type RefObject, useEffect } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController } from "../../chart/ChartController";
import { screenerSignalsExtension } from "../../chart/screenerSignals";
import type { WindowId } from "../../layout/kinds";
import { useScreenerSignalsStore } from "../../stores/screenerSignals";

export function useScreenerSignals(ctl: RefObject<ChartController | null>, cellId: WindowId, symbol: SymbolCode): void {
  const held = useScreenerSignalsStore((state) => state.byCell[cellId] ?? null);
  const stale = held !== null && held.symbol !== symbol;
  useEffect(() => {
    if (stale) useScreenerSignalsStore.getState().show(cellId, null);
  }, [stale, cellId]);
  const signals = held !== null && !stale ? held.signals : null;
  useEffect(() => {
    if (signals === null) return;
    return ctl.current?.attach(screenerSignalsExtension(signals));
  }, [ctl, signals]);
}
