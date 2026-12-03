import type { QueryClient } from "@tanstack/react-query";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { symbolInfoQuery } from "../../api/queries";
import { initialColorsFor } from "../../chart/indicators/kinds";
import { nextColor } from "../indicator-dialog/indicatorForm";
import type { MinuteScreenPeriod } from "../../lib/screener";
import { chartWindows, isWindowLocked, type SymbolTarget, useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import type { WindowId } from "../../layout/kinds";
import { exitCellJumpMode, jumpCellToDate } from "../jump/jumpDateAction";

export interface MinuteOpenSync {
  readonly period: MinuteScreenPeriod;
  readonly jumpDate?: KstDate | null;
  readonly venue?: "krx";
  readonly quoteTotalsShares?: boolean;
}

interface ResultOpen {
  code: SymbolCode;
  layoutId: string;
  cellId: WindowId;
  sender: WindowId | null;
  shown: SymbolCode | null;
  phoneTab: ReturnType<typeof useSelectionStore.getState>["phoneTab"];
}

let pendingOpen: ResultOpen | null = null;
let openSeq = 0;
const shownIn = (sender: WindowId | null, cellId: WindowId) => {
  const { layout, groupSymbols } = useLayoutStore.getState();
  return watchedSymbol(layout, sender, cellId, groupSymbols);
};
const toast = (text: string) => useSelectionStore.getState().showToast(text);

export function pendingResultCode(): SymbolCode | null {
  const open = pendingOpen;
  return open && useLayoutStore.getState().layout.id === open.layoutId && useSelectionStore.getState().activeCell === open.cellId
    && shownIn(open.sender, open.cellId) === open.shown && useSelectionStore.getState().phoneTab === open.phoneTab ? open.code : null;
}

export function dropPendingOpen() {
  pendingOpen = null;
  openSeq += 1;
}

function targetChartIds(sender: WindowId | null, cellId: WindowId): WindowId[] {
  const { layout, lockedWindows } = useLayoutStore.getState();
  if (sender === null) {
    const chart = chartWindows(layout).find((w) => w.id === cellId);
    if (!chart) return [];
    if (chart.link !== null) return chartWindows(layout).filter((w) => w.link === chart.link && !isWindowLocked(w, lockedWindows)).map((w) => w.id);
    return isWindowLocked(chart, lockedWindows) ? [] : [chart.id];
  }
  const link = layout.windows.find((w) => w.id === sender)?.link ?? null;
  if (link === null) return [];
  return chartWindows(layout).filter((w) => w.link === link && !isWindowLocked(w, lockedWindows)).map((w) => w.id);
}

function ensureQuoteTotalsShares(chartId: WindowId): void {
  const chart = chartWindows(useLayoutStore.getState().layout).find((w) => w.id === chartId);
  if (!chart) return;
  const spec = { kind: "quoteTotals", unit: "shares" } as const;
  const existing = chart.chartSettings.indicators.find((ind) => ind.spec.kind === "quoteTotals");
  if (!existing) {
    useLayoutStore.getState().addIndicator(
      chartId,
      spec,
      { colors: initialColorsFor(spec, nextColor(chart.chartSettings.indicators)), width: 1 },
      "panel",
    );
    return;
  }
  if (existing.spec.kind === "quoteTotals" && existing.spec.unit === "shares" && existing.visible) return;
  useLayoutStore.getState().updateIndicator(chartId, existing.id, { spec, visible: true });
}

function scheduleAfterOpen(seq: number, action: () => void) {
  const run = () => {
    if (openSeq === seq) action();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else void Promise.resolve().then(run);
}

export async function openResult(queryClient: QueryClient, code: SymbolCode, sender: WindowId | null, minuteSync?: MinuteOpenSync): Promise<void> {
  const { activeCell: cellId, phoneTab } = useSelectionStore.getState();
  const open: ResultOpen = { code, layoutId: useLayoutStore.getState().layout.id, cellId, sender, shown: shownIn(sender, cellId), phoneTab };
  const seq = ++openSeq;
  pendingOpen = open;
  let target: SymbolTarget;
  try {
    target = await queryClient.fetchQuery(symbolInfoQuery(code));
  } catch {
    target = { code };
  }
  if (pendingOpen !== open || pendingResultCode() === null) return;
  pendingOpen = null;
  const { notice } = useLayoutStore.getState().sendSymbol(sender, cellId, target);
  if (minuteSync && useScreenerStore.getState().followMinutePeriod) {
    if (minuteSync.venue === "krx") useUiStore.getState().setVenue("krx");
    for (const chartId of targetChartIds(sender, cellId)) {
      useLayoutStore.getState().setPeriod(chartId, minuteSync.period);
      if (minuteSync.quoteTotalsShares) ensureQuoteTotalsShares(chartId);
      if (minuteSync.jumpDate) {
        const jumpDate = minuteSync.jumpDate;
        scheduleAfterOpen(seq, () => void jumpCellToDate(chartId, jumpDate));
      } else if (minuteSync.jumpDate === null) {
        scheduleAfterOpen(seq, () => exitCellJumpMode(chartId));
      }
    }
  }
  if (notice) toast(notice);
  useSelectionStore.getState().setPhoneTab("chart");
}

export function openResultInCell(queryClient: QueryClient, code: SymbolCode, sender: WindowId | null, minuteSync?: MinuteOpenSync): Promise<void> {
  const layout = useLayoutStore.getState().layout;
  const senderWindow = sender === null ? undefined : layout.windows.find((w) => w.id === sender);
  return openResult(queryClient, code, senderWindow && senderWindow.link === null ? null : sender, minuteSync);
}
