import { useEffect, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { MarketSocketLike } from "../../feed/marketSocket";
import { keptWhileHidden } from "../../feed/protocol";
import { type CellStatus, type CellView, ChartController } from "../../chart/ChartController";
import { useDrawingSurface } from "../../chart/drawings/useDrawingSurface";
import type { ChartSettings } from "../../chart/settings";
import { readThemeTokens } from "../../chart/theme";
import { windowId } from "../../layout/kinds";
import { PERIOD_LABEL } from "../../lib/symbol";
import { venueLabel } from "../../lib/venue";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { showJumpFailure } from "../../stores/jumpFailure";
import { useMarketSource } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useKeepDateOnPeriodChange, useVenue } from "../../stores/ui";
import { ChartCellOverlays, type ChartOverlayClassNames } from "../grid/ChartCellOverlays";
import { attachController } from "../grid/controllers";
import type { ChartSource } from "../../api/savedSource";
import type { HoverBar } from "../../chart/chartTypes";
import { useChartCellRuntime } from "../grid/useChartCellRuntime";
import { JumpFailureDrop } from "../jump/JumpFailureDrop";
import { useChartVenue } from "../market-window/useShownVenue";
import { marketFeatureOn } from "../status/marketFeed";
import { useWindowReplayKey } from "../tick-replay/scope";
import { usePhoneStockStore } from "./store";

export const PHONE_STOCK_CELL_ID = windowId("phone-stock-chart");

const PHONE_CHART_OVERLAY_CLASSES: ChartOverlayClassNames = {
  keptBars: "phone-stock-chart-banner",
  olderError: "phone-stock-chart-alert",
  olderLoading: "phone-stock-chart-older",
  historyEnd: "phone-stock-chart-alert phone-stock-chart-end",
  errorWrap: "phone-stock-chart-error",
};

export type SubscriptionGate = "active" | "live";

export type GateResumeKind = "none" | "live" | "active";

export interface ChartGateState {
  readonly active: boolean;
  readonly live: boolean;
}

interface GatedSubscription {
  readonly gate: SubscriptionGate;
  readonly open: () => () => void;
  close: (() => void) | null;
}

export interface GatedChartSocket {
  readonly socket: MarketSocketLike;
  setGate(next: ChartGateState): GateResumeKind;
}

const isGateOpen = (gate: SubscriptionGate, state: ChartGateState): boolean =>
  gate === "active" ? state.active : state.active && state.live;

export function createGatedChartSocket(base: MarketSocketLike, initial: ChartGateState): GatedChartSocket {
  let state: ChartGateState = initial;
  let microDroppedSinceLive = !isGateOpen("active", initial);
  const entries = new Set<GatedSubscription>();

  const track = (gate: SubscriptionGate, open: () => () => void): (() => void) => {
    const entry: GatedSubscription = { gate, open, close: isGateOpen(gate, state) ? open() : null };
    entries.add(entry);
    return () => {
      entries.delete(entry);
      entry.close?.();
      entry.close = null;
    };
  };

  const socket: MarketSocketLike = {
    subscribe: (key, handler) => track("active", () => base.subscribe(key, handler)),
    subscribeFeed: (request, handler) =>
      track(keptWhileHidden(request.kind) ? "active" : "live", () => base.subscribeFeed(request, handler)),
    watch: (listener) => base.watch(listener),
    setWatch: (symbols, venue) => base.setWatch(symbols, venue),
    onQuotes: (handler) => base.onQuotes(handler),
  };

  const setGate = (next: ChartGateState): GateResumeKind => {
    const prev = state;
    if (prev.active === next.active && prev.live === next.live) return "none";
    const prevLiveOpen = isGateOpen("live", prev);
    const nextLiveOpen = isGateOpen("live", next);
    state = next;
    if (!next.active) microDroppedSinceLive = true;
    for (const entry of entries) {
      const shouldOpen = isGateOpen(entry.gate, next);
      if (!shouldOpen && entry.close !== null) {
        entry.close();
        entry.close = null;
      } else if (shouldOpen && entry.close === null) {
        entry.close = entry.open();
      }
    }
    if (!prevLiveOpen && nextLiveOpen) {
      const kind: GateResumeKind = microDroppedSinceLive ? "active" : "live";
      microDroppedSinceLive = false;
      return kind;
    }
    return "none";
  };

  return { socket, setGate };
}

export interface PhoneStockChartProps {
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly chartSettings: ChartSettings;
  readonly priceAlerts: readonly number[];
  readonly info: SymbolInfo | undefined;
  readonly previewName?: string;
  readonly active: boolean;
  readonly liveActive: boolean;
  readonly drawingEditable: boolean;
  readonly status: CellStatus;
  readonly onStatus: (next: CellStatus) => void;
  readonly source: ChartSource | null;
  readonly onSource: (next: ChartSource | null) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenIndicators: () => void;
  readonly onSwitchToDaily: () => void;
  readonly onHoverBar?: (next: HoverBar | null) => void;
}

export function PhoneStockChart({
  symbol,
  period,
  chartSettings,
  priceAlerts,
  info,
  previewName,
  active,
  liveActive,
  drawingEditable,
  status,
  onStatus,
  source,
  onSource,
  onOpenSearch,
  onOpenIndicators,
  onSwitchToDaily,
  onHoverBar,
}: PhoneStockChartProps) {
  const appVenue = useVenue();
  const replaying = useWindowReplayKey(PHONE_STOCK_CELL_ID, symbol) !== null;
  const keepDateOnPeriodChange = useKeepDateOnPeriodChange();
  const regularCalendarSupported = marketFeatureOn(useMarketSource(), "regularCalendarBars");
  const venue = useChartVenue(symbol, PHONE_STOCK_CELL_ID);

  const sectionEl = useRef<HTMLElement>(null);
  const chartEl = useRef<HTMLDivElement>(null);
  const ctl = useRef<ChartController | null>(null);
  const gatedSocketRef = useRef<GatedChartSocket | null>(null);
  const lastAppliedRef = useRef<CellView | null>(null);
  const gateRef = useRef<ChartGateState>({ active, live: liveActive });
  gateRef.current = { active, live: liveActive };
  const [venueAnchor, setVenueAnchor] = useState<HTMLElement | null>(null);
  const [sourceAnchor, setSourceAnchor] = useState<HTMLElement | null>(null);
  const [replayGoCursor, setReplayGoCursor] = useState(false);

  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onSourceRef = useRef(onSource);
  onSourceRef.current = onSource;
  const onOpenIndicatorsRef = useRef(onOpenIndicators);
  onOpenIndicatorsRef.current = onOpenIndicators;
  const onHoverBarRef = useRef(onHoverBar);
  onHoverBarRef.current = onHoverBar;

  useEffect(() => {
    const gated = createGatedChartSocket(marketSocket, gateRef.current);
    gatedSocketRef.current = gated;
    const controller = new ChartController(chartEl.current!, {
      cellId: PHONE_STOCK_CELL_ID,
      tokens: readThemeTokens(chartEl.current!),
      lastPriceGlow: true,
      crosshairExitsOnTouchEnd: true,
      onStatus: (next) => onStatusRef.current(next),
      socket: gated.socket,
      onJumpBadge: (next) => useJumpBadgeStore.getState().setJumpBadge(PHONE_STOCK_CELL_ID, next),
      onNotice: (message, tone) => {
        useSelectionStore.getState().showToast(message);
        if (tone === "failed") showJumpFailure(PHONE_STOCK_CELL_ID, message);
      },
      onIndicatorCommand: (id, command) => {
        const store = usePhoneStockStore.getState();
        if (command === "toggle") store.toggleIndicatorVisible(id);
        else if (command === "remove") store.removeIndicator(id);
        else if (command === "edit") onOpenIndicatorsRef.current();
      },
      onSource: (next) => onSourceRef.current(next),
      onReplayGoCursor: setReplayGoCursor,
    });
    ctl.current = controller;
    setVenueAnchor(controller.venueAnchor);
    setSourceAnchor(controller.sourceAnchor);
    const detach = attachController(PHONE_STOCK_CELL_ID, controller);
    const unsubscribeHoverBar = controller.subscribeHoverBar((next) => onHoverBarRef.current?.(next));
    return () => {
      unsubscribeHoverBar();
      detach();
      useJumpBadgeStore.getState().clearJumpBadge(PHONE_STOCK_CELL_ID);
      controller.dispose();
      ctl.current = null;
      gatedSocketRef.current = null;
      lastAppliedRef.current = null;
    };
  }, []);

  useDrawingSurface(ctl, PHONE_STOCK_CELL_ID, { symbol, period, editable: drawingEditable });

  useEffect(() => {
    const controller = ctl.current;
    const gated = gatedSocketRef.current;
    if (!controller || !gated) return;

    if (!active) {
      gated.setGate({ active, live: liveActive });
      controller.setActive(liveActive, active);
      return;
    }

    const prev = lastAppliedRef.current;
    const targetChanged =
      prev === null ||
      prev.symbol !== symbol ||
      prev.venue !== venue ||
      prev.period !== period;
    const needsApply =
      targetChanged ||
      prev.settings !== chartSettings ||
      prev.info !== info ||
      prev.keepDateOnPeriodChange !== keepDateOnPeriodChange ||
      prev.regularCalendarSupported !== regularCalendarSupported;

    controller.setActive(liveActive, active);

    if (targetChanged) {
      const nextView: CellView = {
        symbol,
        venue,
        period,
        settings: chartSettings,
        info,
        keepDateOnPeriodChange,
        regularCalendarSupported,
      };
      controller.apply(nextView);
      lastAppliedRef.current = nextView;
      gated.setGate({ active, live: liveActive });
      return;
    }

    const resume = gated.setGate({ active, live: liveActive });
    if (needsApply) {
      const nextView: CellView = {
        symbol,
        venue,
        period,
        settings: chartSettings,
        info,
        keepDateOnPeriodChange,
        regularCalendarSupported,
      };
      controller.apply(nextView);
      lastAppliedRef.current = nextView;
    }
    if (resume !== "none" && !controller.isTickReplayActive()) {
      controller.reload(resume === "live" ? { preserveMicro: true } : undefined);
    }
  }, [
    active,
    liveActive,
    symbol,
    venue,
    period,
    chartSettings,
    info,
    keepDateOnPeriodChange,
    regularCalendarSupported,
  ]);

  useEffect(() => {
    ctl.current?.setPriceAlerts(priceAlerts);
  }, [priceAlerts]);

  const runtime = useChartCellRuntime({
    cellId: PHONE_STOCK_CELL_ID,
    ctl,
    sectionEl,
    symbol,
    venue,
    period,
    chartSettings,
    status,
    visible: active && liveActive,
    onOpenSearch,
  });

  const name = info?.name ?? previewName ?? symbol;

  return (
    <section
      ref={sectionEl}
      data-cell={PHONE_STOCK_CELL_ID}
      tabIndex={0}
      aria-label={`칸 1: ${[name, venueLabel(symbol, venue), PERIOD_LABEL[period]].filter(Boolean).join(" ")}`}
      aria-busy={runtime.showLoading}
      className="phone-stock-chart-cell"
    >
      <div ref={chartEl} className="phone-stock-chart-canvas" />
      <JumpFailureDrop cellId={PHONE_STOCK_CELL_ID} />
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
        onSwitchToDaily={onSwitchToDaily}
        onRunCellAction={runtime.runCellAction}
        replayGoCursor={replayGoCursor}
        onReplayGoCursor={() => ctl.current?.jumpToReplayCursor()}
        classNames={PHONE_CHART_OVERLAY_CLASSES}
      />
    </section>
  );
}
