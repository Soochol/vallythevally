import { createPortal } from "react-dom";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSymbolInfo, useSymbolInfos } from "../../api/queries";
import { barTargetDate, kstDateOf } from "../../chart/barJump";
import { type CellStatus, ChartController } from "../../chart/ChartController";
import { barSeconds } from "../../chart/fillMarks";
import { crosshairGroupKey, crosshairSync } from "../../chart/crosshairSync";
import { useDrawingSurface } from "../../chart/drawings/useDrawingSurface";
import type { IndicatorCommand } from "../../chart/indicators/legendRows";
import { resolvePanelScales } from "../../chart/indicators/scales";
import { readThemeTokens } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode, PERIOD_LABEL } from "../../lib/symbol";
import { venueLabel } from "../../lib/venue";
import { matchesSnapTarget, useChartPointerStore } from "../../stores/chartPointer";
import { useCodeStage } from "../../stores/customIndicatorStage";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useGroupDateStore } from "../../stores/groupDate";
import { useJumpBadgeStore, useViewedPastDate } from "../../stores/jumpBadge";
import { showJumpFailure } from "../../stores/jumpFailure";
import { useMatchedDayStore } from "../../stores/matchedDay";
import { chartNumber, chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { marketSocket } from "../../stores/realtime";
import { useIsVisitor } from "../../stores/persist";
import { usePriceAlertsStore } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import { useKeepDateOnPeriodChange, useUiStore, useVenue } from "../../stores/ui";
import { DrawingOverlay } from "../drawings/DrawingOverlay";
import { openIndicatorBubble, openLegendPop } from "../indicator-command/open";
import { reportIndicatorHits } from "../price-alerts/reportIndicatorHits";
import { requestCode } from "../code-panel/requestCode";
import { addMaLine, removeMaGroup, toggleMaGroup } from "../indicator-command/maActions";
import { indicatorScrub } from "../indicator-command/scrub";
import { useShownSettings } from "../indicator-command/preview";
import { useIndicatorGhost } from "../indicator-command/ghost";
import { removeIndicatorWithUndo } from "../indicator-inspector/removalUndo";
import { CompanyMark } from "../list/SymbolMark";
import { JumpFailureDrop } from "../jump/JumpFailureDrop";
import { useChartDateJump } from "../jump/useChartDateJump";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { useChartVenue } from "../market-window/useShownVenue";
import { SimilarChartOverlay } from "../similar/SimilarChartOverlay";
import { SimilarNavBar } from "../similar/SimilarNavBar";
import { marketFeatureOn } from "../status/marketFeed";
import { ChartReplayFills } from "../tick-replay/ChartReplayFills";
import { useWindowReplayKey } from "../tick-replay/scope";
import { useSymbolRowMenu } from "../watch/SymbolRowMenu";
import { useWindowHeadSlot } from "../workspace/windowHeadSlot";
import { useWindowVisible } from "../workspace/windowVisibility";
import { AxisMode } from "./AxisMode";
import { ChartCellOverlays } from "./ChartCellOverlays";
import { ChartPriceMenu } from "./ChartPriceMenu";
import { attachController } from "./controllers";
import type { ChartSource } from "../../api/savedSource";
import { useChartCellRuntime } from "./useChartCellRuntime";
import { usePriceLink } from "./usePriceLink";
import { useScreenerSignals } from "./useScreenerSignals";
import { useShownDayBand } from "./useShownDayBand";

const PriceAlertLines = lazy(() => import("../price-alerts/PriceAlertLines").then((module) => ({ default: module.PriceAlertLines })));
const OwnTrading = lazy(() => import("../own-trading/OwnTrading").then((module) => ({ default: module.OwnTrading })));
const BarCountdown = lazy(() => import("../own-trading/BarCountdown").then((module) => ({ default: module.BarCountdown })));
const MoveReasonBadge = lazy(() => import("../move-reason/MoveReasonBadge").then((module) => ({ default: module.MoveReasonBadge })));

function runIndicatorCommand(cellId: WindowId, id: string, command: Exclude<IndicatorCommand, "edit">): void {
  const store = useLayoutStore.getState();
  const cell = chartWindows(store.layout).find((c) => c.id === cellId);
  const config = cell?.chartSettings.indicators.find((i) => i.id === id);
  if (!cell || !config) return;
  switch (command) {
    case "editGroup":
      if (config.spec.kind === "ma") openLegendPop(cellId, { kind: "group", method: config.spec.method });
      return;
    case "addLine": {
      if (config.spec.kind !== "ma") return;
      const added = addMaLine(cellId, config.spec.method);
      if (added !== null) openLegendPop(cellId, { kind: "value", indicatorId: added, field: "period" });
      return;
    }
    case "collapse":
      return store.togglePanel(cellId, config.panel);
    case "code":
      return void requestCode({ from: "chart", chart: cellId, code: { configId: id } });
    case "toggleGroup":
      return config.spec.kind === "ma" ? toggleMaGroup(cellId, config.spec.method) : undefined;
    case "removeGroup":
      return config.spec.kind === "ma" ? removeMaGroup(cellId, config.spec.method) : undefined;
    case "toggle":
      return store.updateIndicator(cellId, id, { visible: !config.visible });
    case "remove":
      return removeIndicatorWithUndo(cellId, config);
    case "axis": {
      if (config.panel === "price") return;
      const slot = resolvePanelScales(cell.chartSettings.indicators, config.panel).get(id)?.slot ?? "right";
      return slot === "right" ? store.setIndicatorAxis(cellId, id, "overlay") : store.takeRightAxis(cellId, id);
    }
  }
}

interface Props {
  cellId: WindowId;
  status: CellStatus;
  onStatus: (s: CellStatus) => void;
}

export function ChartCell({ cellId, status, onStatus }: Props) {
  const cell = useCell(cellId);
  const layoutId = useLayoutStore((s) => s.layout.id);
  const layoutSession = useLayoutStore((s) => s.session);
  const crosshairScope = useUiStore((s) => (s.prefs.crosshairSync.enabled ? s.prefs.crosshairSync.scope : null));
  const { settings: chartSettings, preview } = useShownSettings(cellId, cell.chartSettings);
  const ghost = useIndicatorGhost((s) => (s.current?.cellId === cellId ? s.current.config : null));
  const info = useSymbolInfo(cell.symbol).data;
  const infoRef = useRef(info);
  infoRef.current = info;
  const regularClosed = useSymbolRegularClosed(cell.symbol);
  const regularCalendarSupported = marketFeatureOn(useMarketSource(), "regularCalendarBars");
  const appVenue = useVenue();
  const keepDateOnPeriodChange = useKeepDateOnPeriodChange();
  const venue = useChartVenue(cell.symbol, cellId);
  const compareInfos = useSymbolInfos(cell.chartSettings.compare);
  const compareKey = compareInfos.map((i) => `${i.code}:${i.name}`).join("|");
  const compareNames = useMemo(() => Object.fromEntries(compareInfos.map((i) => [i.code, i.name])), [compareKey]);
  const pointerSnap = useChartPointerStore((s) => s.snap);
  const lastSnapSeq = useRef(0);
  const openSearch = useSelectionStore((s) => s.openSearch);
  const editingIndicatorId = useSelectionStore((s) => {
    if (s.chartPop?.kind === "indicator" && s.chartPop.cellId === cellId) return s.chartPop.indicatorId;
    if (s.chartPop?.kind === "legend" && s.chartPop.cellId === cellId && s.chartPop.target.kind !== "group") return s.chartPop.target.indicatorId;
    return null;
  });
  const windowVisible = useWindowVisible();
  const sectionEl = useRef<HTMLElement>(null);
  const chartEl = useRef<HTMLDivElement>(null);
  const ctl = useRef<ChartController | null>(null);
  const [corner, setCorner] = useState({ width: 72, height: 28 });
  const [venueAnchor, setVenueAnchor] = useState<HTMLElement | null>(null);
  const [symbolAnchor, setSymbolAnchor] = useState<HTMLElement | null>(null);
  const [sourceAnchor, setSourceAnchor] = useState<HTMLElement | null>(null);
  const [reasonAnchor, setReasonAnchor] = useState<HTMLElement | null>(null);
  const jumpToReasonDate = useChartDateJump(cellId, cell.symbol, status.kind === "ready");
  const { rowMenuOf, rowMenu } = useSymbolRowMenu(sectionEl);
  const [source, setSource] = useState<ChartSource | null>(null);
  const [replayGoCursor, setReplayGoCursor] = useState(false);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const headSlot = useWindowHeadSlot(cellId, "title");
  const cellIdRef = useRef(cellId);
  cellIdRef.current = cellId;

  useEffect(() => {
    const c = new ChartController(chartEl.current!, {
      cellId: cellIdRef.current,
      tokens: readThemeTokens(),
      onStatus: (s) => onStatusRef.current(s),
      socket: marketSocket,
      onJumpBadge: (next) => useJumpBadgeStore.getState().setJumpBadge(cellIdRef.current, next),
      onMatchedDay: (day) => useMatchedDayStore.getState().setMatchedDay(cellIdRef.current, day),
      onNotice: (message, tone) => {
        useSelectionStore.getState().showToast(message);
        if (tone === "failed") showJumpFailure(cellIdRef.current, message);
      },
      onIndicatorCommand: (id, command, anchor, field) => {
        if (command !== "edit") return runIndicatorCommand(cellIdRef.current, id, command);
        openIndicatorBubble(cellIdRef.current, id, anchor, field ?? null);
      },
      indicatorScrub: (id, field) => indicatorScrub(cellIdRef.current, id, field),
      onIndicatorMerge: (indicatorId, targetPanelId) => useLayoutStore.getState().mergeIndicatorIntoPanel(cellIdRef.current, indicatorId, targetPanelId),
      onIndicatorSplit: (indicatorId, insertAt) => useLayoutStore.getState().splitIndicatorToNewPanel(cellIdRef.current, indicatorId, insertAt),
      onPriceIndicatorReorder: (indicatorId, place) => useLayoutStore.getState().reorderPriceIndicator(cellIdRef.current, indicatorId, place),
      onPanelStretch: (stretches) => useLayoutStore.getState().setPanelStretches(cellIdRef.current, stretches),
      onCompareRemove: (code) => useLayoutStore.getState().removeCompare(cellIdRef.current, code),
      onCorner: setCorner,
      onSource: setSource,
      onReplayGoCursor: setReplayGoCursor,
      onIndicatorAlerts: (hits) => reportIndicatorHits(cellIdRef.current, (symbol) => (infoRef.current?.code === symbol ? infoRef.current.name : symbol), hits),
    });
    ctl.current = c;
    setVenueAnchor(c.venueAnchor);
    setSymbolAnchor(c.symbolAnchor);
    setSourceAnchor(c.sourceAnchor);
    setReasonAnchor(c.reasonAnchor);
    return () => {
      c.dispose();
      ctl.current = null;
    };
  }, []);

  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    controller.setCellId(cellId);
    useJumpBadgeStore.getState().setJumpBadge(cellId, controller.jumpBadgeState());
    useMatchedDayStore.getState().setMatchedDay(cellId, controller.matchedDay());
    const detach = attachController(cellId, controller);
    return () => {
      detach();
      useJumpBadgeStore.getState().clearJumpBadge(cellId);
      useMatchedDayStore.getState().clearMatchedDay(cellId);
    };
  }, [cellId]);

  useEffect(() => {
    const head = ctl.current?.headElement;
    const home = head?.parentElement;
    if (!head || !home || headSlot === null) return;
    headSlot.append(head);
    return () => home.prepend(head);
  }, [headSlot]);

  useEffect(() => {
    const head = ctl.current?.headElement;
    if (head) head.dataset.period = PERIOD_LABEL[cell.period];
  }, [cell.period]);

  useEffect(() => {
    ctl.current?.setActive(windowVisible);
  }, [windowVisible]);

  const staged = useCodeStage((s) => s.windowId === cellId);
  useEffect(() => ctl.current?.releasePointer(), [staged]);

  useEffect(() => {
    if (crosshairScope === null || !ctl.current) return;
    const key = crosshairGroupKey(crosshairScope, `${layoutSession}:${layoutId}`, cell);
    if (key === null) return;
    return crosshairSync.connect(key, ctl.current);
  }, [cellId, layoutId, layoutSession, crosshairScope, cell.symbol, cell.link]);

  useEffect(() => {
    const controller = ctl.current;
    const link = cell.link;
    if (!controller) return;
    let prevSelectedCount = cellDrawing(useDrawingSession.getState(), cellId).selected.length;
    let deselectedAtMs = -Infinity;
    const unsubDrawing = useDrawingSession.subscribe((state) => {
      const nextCount = cellDrawing(state, cellId).selected.length;
      if (prevSelectedCount > 0 && nextCount === 0) {
        deselectedAtMs = performance.now();
      }
      prevSelectedCount = nextCount;
    });
    const unsubClick = controller.subscribeBarClick((bar) => {
      if (performance.now() - deselectedAtMs < 400) return;
      const drawingState = useDrawingSession.getState();
      const drawing = cellDrawing(drawingState, cellId);
      if (
        drawingState.tool !== null ||
        drawingState.mode !== null ||
        drawing.editor !== null ||
        drawing.selected.length > 0
      ) {
        return;
      }
      if (link === null) return;
      const today = kstDateOf(Math.floor(Date.now() / 1000));
      useGroupDateStore.getState().publishGroupDate(link, barTargetDate(bar.t, bar.period, today));
    });
    return () => {
      unsubDrawing();
      unsubClick();
    };
  }, [cellId, cell.link]);

  useEffect(() => {
    ctl.current?.apply({ symbol: cell.symbol, venue, period: cell.period, settings: chartSettings, info, previewIndicator: preview?.id ?? null, focusedIndicator: preview?.id ?? null, ghost, compareNames, keepDateOnPeriodChange, regularClosed, regularCalendarSupported });
  }, [cell, chartSettings, venue, info, preview, ghost, compareNames, keepDateOnPeriodChange, regularClosed, regularCalendarSupported]);

  useEffect(() => {
    const root = chartEl.current;
    if (!root) return;
    for (const active of root.querySelectorAll<HTMLElement>("[data-indicator-editing]")) {
      delete active.dataset.indicatorEditing;
    }
    if (editingIndicatorId === null) return;
    const escaped = CSS.escape(editingIndicatorId);
    const row = root.querySelector<HTMLElement>(`[data-indicator-row="${escaped}"], [data-indicator-group-item="${escaped}"]`);
    if (row) row.dataset.indicatorEditing = "true";
    return () => {
      if (row) delete row.dataset.indicatorEditing;
    };
  }, [editingIndicatorId, chartSettings]);

  useEffect(() => {
    if (!pointerSnap) return;
    if (lastSnapSeq.current === pointerSnap.seq) return;
    if (!matchesSnapTarget(pointerSnap.target, cellId, cell.link)) {
      lastSnapSeq.current = pointerSnap.seq;
      return;
    }
    if (pointerSnap.symbol !== cell.symbol || status.kind !== "ready" || !ctl.current) return;
    if (ctl.current.snapCrosshair(pointerSnap.symbol, pointerSnap.bar)) {
      lastSnapSeq.current = pointerSnap.seq;
    }
  }, [pointerSnap, cell.symbol, cell.link, cellId, status.kind]);

  useDrawingSurface(ctl, cellId);
  const visitor = useIsVisitor();
  const hasAlerts = usePriceAlertsStore((s) => s.alerts.some((alert) => alert.code === cell.symbol)) && !visitor;
  const pricePoints = usePriceLink(ctl, { cellId, symbol: cell.symbol, kind: info?.kind ?? null, enabled: crosshairScope !== null });
  useShownDayBand(ctl, cellId, cell.period === "D");
  useScreenerSignals(ctl, cellId, cell.symbol);

  const runtime = useChartCellRuntime({
    cellId,
    ctl,
    sectionEl,
    symbol: cell.symbol,
    venue,
    period: cell.period,
    chartSettings,
    status,
    visible: windowVisible,
    onOpenSearch: openSearch,
  });

  const cellNumber = useLayoutStore((s) => chartNumber(s.layout, cellId));
  const name = info?.name ?? cell.symbol;
  const isIndex = isIndexCode(cell.symbol);
  const viewedPastDate = useViewedPastDate(cellId);
  const replaying = useWindowReplayKey(cellId, cell.symbol) !== null;
  const live = !replaying && viewedPastDate === null && status.kind === "ready";
  const countedSeconds = chartSettings.showBarCountdown && !regularClosed ? barSeconds(cell.period) : null;

  return (
    <section
      ref={sectionEl}
      data-cell={cellId}
      tabIndex={0}
      aria-label={`칸 ${cellNumber}: ${[name, venueLabel(cell.symbol, venue), PERIOD_LABEL[cell.period]].filter(Boolean).join(" ")}`}
      aria-busy={runtime.showLoading}
      className="relative min-h-0 min-w-0 flex-1 bg-chart-bg"
    >
      <div ref={chartEl} className="isolate absolute inset-0" />
      {status.kind === "ready" && <AxisMode cellId={cellId} corner={corner} />}
      {symbolAnchor && createPortal(<><CompanyMark code={cell.symbol} name={name} size="name" /><InlineSymbolInput windowId={cellId} code={cell.symbol} name={info?.name ?? null} allowIndex className="inline-sym-chart" menu={isIndex ? undefined : rowMenuOf({ code: cell.symbol, name })} /></>, symbolAnchor)}
      {rowMenu}
      <DrawingOverlay cellId={cellId} />
      <ChartPriceMenu key={cell.symbol} cellId={cellId} name={name} ctl={ctl} ready={status.kind === "ready"} points={pricePoints} axisWidth={corner.width} />
      {status.kind === "ready" && hasAlerts && <Suspense fallback={null}><PriceAlertLines key={cell.symbol} ctl={ctl} symbol={cell.symbol} kind={info?.kind ?? null} axisWidth={corner.width} /></Suspense>}
      {live && !isIndex && !visitor && (chartSettings.averageLine.on || chartSettings.showOwnTrades) && (
        <Suspense fallback={null}><OwnTrading key={cell.symbol} cellId={cellId} ctl={ctl} symbol={cell.symbol} period={cell.period} averageLine={chartSettings.averageLine} showTrades={chartSettings.showOwnTrades} axisWidth={corner.width} /></Suspense>
      )}
      {live && countedSeconds !== null && (
        <Suspense fallback={null}><BarCountdown cellId={cellId} ctl={ctl} barSeconds={countedSeconds} regularOnly={isIndex || (chartSettings.regularHoursOnly && venue !== "nxt")} axisWidth={corner.width} /></Suspense>
      )}
      <SimilarChartOverlay cellId={cellId} controllerRef={ctl} hostRef={sectionEl} />
      <SimilarNavBar cellId={cellId} />
      {reasonAnchor && info?.kind === "common" && createPortal(
        <Suspense fallback={null}>
          <MoveReasonBadge
            cellId={cellId}
            symbol={cell.symbol}
            period={cell.period}
            onPickDate={jumpToReasonDate}
          />
        </Suspense>,
        reasonAnchor,
      )}
      {symbolAnchor && <ChartReplayFills ctl={ctl} cellId={cellId} symbol={cell.symbol} period={cell.period} />}
      <JumpFailureDrop cellId={cellId} />
      <ChartCellOverlays
        venueAnchor={venueAnchor}
        venue={venue}
        appVenue={appVenue}
        replaying={replaying}
        sourceAnchor={sourceAnchor}
        source={source}
        status={status}
        showLoading={runtime.showLoading}
        keptBars={runtime.keptBars}
        olderError={runtime.olderError}
        error={runtime.error}
        notice={runtime.notice}
        onReload={() => ctl.current?.reload()}
        onRetryOlder={() => ctl.current?.retryOlder()}
        onSwitchToDaily={() => useLayoutStore.getState().setPeriod(cellId, "D")}
        onRunCellAction={runtime.runCellAction}
        replayGoCursor={replayGoCursor}
        onReplayGoCursor={() => ctl.current?.jumpToReplayCursor()}
        replayGoCursorRightPx={corner.width + 8}
      />
    </section>
  );
}
