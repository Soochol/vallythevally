import { type RefObject, useEffect } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { useScreenerSignalsStore } from "../../stores/screenerSignals";
import { loadScreenPart } from "../shell/screenPart";

export function useScreenerSignals(ctl: RefObject<ChartController | null>, cellId: WindowId, symbol: SymbolCode): void {
  const held = useScreenerSignalsStore((state) => state.byCell[cellId] ?? null);
  const stale = held !== null && held.symbol !== symbol;
  useEffect(() => {
    if (stale) useScreenerSignalsStore.getState().show(cellId, null);
  }, [stale, cellId]);
  const signals = held !== null && !stale ? held.signals : null;
  const level = held !== null && !stale ? held.level ?? null : null;
  useEffect(() => {
    if (signals === null) return;
    let detach: (() => void) | undefined;
    let left = false;
    loadScreenPart(() => import("../../chart/screenerSignals")).then(({ screenerSignalsExtension }) => {
      if (!left) detach = ctl.current?.attach(screenerSignalsExtension(signals, level));
    }, () => undefined);
    return () => {
      left = true;
      detach?.();
    };
  }, [ctl, signals, level]);
}
