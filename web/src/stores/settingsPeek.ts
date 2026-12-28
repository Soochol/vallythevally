import { useMemo } from "react";
import { create } from "zustand";
import type { IndexIntradayView } from "../api/generated/IndexIntradayView";
import type { IndexSeries } from "../api/generated/IndexSeries";
import type { WindowId } from "../layout/kinds";
import type { OrderSettings } from "../layout/windows/orderSettings";
import type { TapeMatrixShow } from "../layout/windows/tapeMatrixConfig";
import type { TradeHighlight } from "../layout/windows/tradeHighlight";
import type { ScreenerExtraColumn } from "../lib/screener";
import type { WatchColumn } from "../lib/watchlist";
import type { ChartWindowState } from "./layout";

export interface ScreenerColumnPrefs {
  readonly extraColumns: readonly ScreenerExtraColumn[];
  readonly hiddenAutoColumns: readonly ScreenerExtraColumn[];
  readonly showBars: boolean;
}

export interface IndexLook {
  readonly series: readonly IndexSeries[] | undefined;
  readonly view: IndexIntradayView | undefined;
}

interface PeekShapes {
  tradesMinWon: number;
  tradeHighlight: TradeHighlight;
  ladder: OrderSettings;
  tapeMatrix: TapeMatrixShow;
  chart: ChartWindowState["chartSettings"];
  index: IndexLook;
  screenerColumns: ScreenerColumnPrefs;
  watchColumns: readonly WatchColumn[];
}

type Change<T> = (saved: T) => T;

interface PeekStore {
  readonly key: keyof PeekShapes | null;
  readonly windowId: WindowId | null;
  readonly change: unknown;
}

const NOTHING: PeekStore = { key: null, windowId: null, change: null };

const useSettingsPeek = create<PeekStore>()(() => NOTHING);

export function peekSetting<K extends keyof PeekShapes>(key: K, change: Change<PeekShapes[K]>, windowId: WindowId | null = null): void {
  useSettingsPeek.setState({ key, windowId, change });
}

export function endSettingPeek(): void {
  if (useSettingsPeek.getState().change !== null) useSettingsPeek.setState(NOTHING);
}

export function usePeeked<K extends keyof PeekShapes>(key: K, saved: PeekShapes[K], windowId: WindowId | null = null): PeekShapes[K] {
  const change = useSettingsPeek((s) => (s.key === key && s.windowId === windowId ? (s.change as Change<PeekShapes[K]> | null) : null));
  return useMemo(() => (change === null ? saved : change(saved)), [change, saved]);
}
