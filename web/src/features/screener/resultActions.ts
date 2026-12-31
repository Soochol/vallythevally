import type { QueryClient } from "@tanstack/react-query";
import type { KstDate } from "../../api/generated/KstDate";
import type { ScreenerSignal } from "../../api/generated/ScreenerSignal";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { symbolInfoQuery } from "../../api/queries";
import { defaultWidthFor, initialColorsFor, KINDS, type QuoteRatioSpec, type QuoteTotalsSpec } from "../../chart/indicators/kinds";
import { nextColor } from "../indicator-dialog/indicatorForm";
import type { MinuteScreenPeriod } from "../../lib/screener";
import { isIntraday } from "../../lib/time";
import { chartWindows, isWindowLocked, type SymbolTarget, useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useScreenerSignalsStore } from "../../stores/screenerSignals";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import type { WindowId } from "../../layout/kinds";
import { exitCellJumpMode, jumpCellToDate } from "../jump/jumpDateAction";
import { clearCellMatchedDay, focusCellMatchedDay } from "../jump/matchedDayAction";

export interface MinuteOpenSync {
  readonly period: MinuteScreenPeriod;
  readonly jumpDate?: KstDate | null;
  readonly venue?: "krx";
  readonly quoteTotalsShares?: boolean;
  readonly quoteRatio?: boolean;
}

export interface ResultSignals {
  readonly list: readonly ScreenerSignal[];
  readonly asOf: KstDate;
  readonly level?: number;
}

export interface ResultOpenOptions {
  readonly minuteSync?: MinuteOpenSync;
  readonly pastDay?: KstDate;
  readonly signals?: ResultSignals;
}

function resolveOpenOptions(options?: MinuteOpenSync | ResultOpenOptions): ResultOpenOptions {
  if (!options) return {};
  return "period" in options ? { minuteSync: options } : options;
}

interface ResultOpen {
  code: SymbolCode;
  layoutId: string;
  cellId: WindowId;
  sender: WindowId | null;
  shown: SymbolCode | null;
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
    && shownIn(open.sender, open.cellId) === open.shown ? open.code : null;
}

export function dropPendingOpen() {
  pendingOpen = null;
  openSeq += 1;
}

function targetCharts(sender: WindowId | null, cellId: WindowId, opts?: { readonly fallbackToActiveCell?: boolean }) {
  const { layout, lockedWindows } = useLayoutStore.getState();
  const charts = chartWindows(layout);
  const unlocked = (chart: (typeof charts)[number]) => !isWindowLocked(chart, lockedWindows);
  if (sender !== null) {
    const link = layout.windows.find((w) => w.id === sender)?.link ?? null;
    if (link !== null) return charts.filter((w) => w.link === link && unlocked(w));
    if (!opts?.fallbackToActiveCell) return [];
    const active = charts.find((w) => w.id === cellId);
    return active && unlocked(active) ? [active] : [];
  }
  const active = charts.find((w) => w.id === cellId);
  if (!active) return [];
  if (!opts?.fallbackToActiveCell && active.link !== null) {
    return charts.filter((w) => w.link === active.link && unlocked(w));
  }
  return unlocked(active) ? [active] : [];
}

function ensureQuoteIndicator(chartId: WindowId, spec: QuoteTotalsSpec | QuoteRatioSpec): void {
  const chart = chartWindows(useLayoutStore.getState().layout).find((w) => w.id === chartId);
  if (!chart) return;
  const existing = chart.chartSettings.indicators.find((ind) => ind.spec.kind === spec.kind);
  if (!existing) {
    useLayoutStore.getState().addIndicator(
      chartId,
      spec,
      { colors: initialColorsFor(spec, nextColor(chart.chartSettings.indicators)), width: defaultWidthFor(spec.kind) },
      "panel",
    );
    return;
  }
  const switched = spec.kind === "quoteTotals" && existing.spec.kind === "quoteTotals" && existing.spec.unit !== spec.unit ? { ...existing.spec, unit: spec.unit } : null;
  if (switched === null && existing.visible) return;
  useLayoutStore.getState().updateIndicator(chartId, existing.id, switched === null ? { visible: true } : { spec: switched, visible: true });
}

function scheduleAfterOpen(seq: number, action: () => void) {
  const run = () => {
    if (openSeq === seq) action();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else void Promise.resolve().then(run);
}

export async function openResult(
  queryClient: QueryClient,
  code: SymbolCode,
  sender: WindowId | null,
  options?: MinuteOpenSync | ResultOpenOptions,
): Promise<void> {
  const { minuteSync, pastDay, signals } = resolveOpenOptions(options);
  const marked = signals && (signals.list.length > 0 || signals.level !== undefined) ? signals : null;
  const showSignals = (chartId: WindowId, anchored: boolean) => useScreenerSignalsStore.getState().show(chartId, marked && { symbol: code, signals: marked.list, anchored, ...(marked.level === undefined ? {} : { level: marked.level }) });
  const { activeCell: cellId } = useSelectionStore.getState();
  const layoutState = useLayoutStore.getState();
  const senderWindow = sender === null ? undefined : layoutState.layout.windows.find((w) => w.id === sender);
  const effectiveSender = pastDay !== undefined && senderWindow && senderWindow.link === null ? null : sender;
  const open: ResultOpen = { code, layoutId: layoutState.layout.id, cellId, sender: effectiveSender, shown: shownIn(effectiveSender, cellId) };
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
  const { notice } = useLayoutStore.getState().sendSymbol(effectiveSender, cellId, target);
  if (pastDay !== undefined) {
    const followPastDay = useScreenerStore.getState().followPastDay;
    for (const chart of targetCharts(sender, cellId, { fallbackToActiveCell: true })) {
      const chartId = chart.id;
      const intraday = isIntraday(chart.period);
      if (followPastDay) {
        if (intraday) {
          scheduleAfterOpen(seq, () => void jumpCellToDate(chartId, pastDay));
        } else {
          scheduleAfterOpen(seq, () => focusCellMatchedDay(chartId, pastDay));
        }
      } else if (!intraday) {
        scheduleAfterOpen(seq, () => clearCellMatchedDay(chartId, { returnToLatest: false }));
      }
      scheduleAfterOpen(seq, () => showSignals(chartId, followPastDay && !intraday));
    }
  } else if (minuteSync && useScreenerStore.getState().followMinutePeriod) {
    if (minuteSync.venue === "krx") useUiStore.getState().setVenue("krx");
    for (const chart of targetCharts(sender, cellId)) {
      const chartId = chart.id;
      useLayoutStore.getState().setPeriod(chartId, minuteSync.period);
      if (minuteSync.quoteTotalsShares) ensureQuoteIndicator(chartId, { ...KINDS.quoteTotals.defaults, unit: "shares" });
      if (minuteSync.quoteRatio) ensureQuoteIndicator(chartId, { kind: "quoteRatio", view: "area" });
      if (minuteSync.jumpDate) {
        const jumpDate = minuteSync.jumpDate;
        scheduleAfterOpen(seq, () => void jumpCellToDate(chartId, jumpDate));
      } else if (minuteSync.jumpDate === null) {
        scheduleAfterOpen(seq, () => exitCellJumpMode(chartId));
      }
      scheduleAfterOpen(seq, () => showSignals(chartId, false));
    }
  } else {
    const day = marked?.list.reduce<KstDate | undefined>((latest, signal) => (latest === undefined || signal.date > latest ? signal.date : latest), undefined);
    for (const chart of targetCharts(sender, cellId)) {
      const chartId = chart.id;
      const intraday = isIntraday(chart.period);
      scheduleAfterOpen(seq, () => {
        if (day !== undefined && !intraday) focusCellMatchedDay(chartId, day);
        else {
          clearCellMatchedDay(chartId, { returnToLatest: false });
          if (day !== undefined && day < marked!.asOf) void jumpCellToDate(chartId, day);
        }
        showSignals(chartId, day !== undefined && !intraday);
      });
    }
  }
  if (notice) toast(notice);
}

export function openResultInCell(
  queryClient: QueryClient,
  code: SymbolCode,
  sender: WindowId | null,
  options?: MinuteOpenSync | ResultOpenOptions,
): Promise<void> {
  const layout = useLayoutStore.getState().layout;
  const senderWindow = sender === null ? undefined : layout.windows.find((w) => w.id === sender);
  return openResult(queryClient, code, senderWindow && senderWindow.link === null ? null : sender, options);
}
