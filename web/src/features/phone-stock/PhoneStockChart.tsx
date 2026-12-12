import { useEffect, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { MarketSocketLike } from "../../feed/marketSocket";
import { type CellStatus, ChartController } from "../../chart/ChartController";
import { useDrawingSurface } from "../../chart/drawings/useDrawingSurface";
import type { ChartSettings } from "../../chart/settings";
import { readThemeTokens } from "../../chart/theme";
import { windowId } from "../../layout/kinds";
import { PERIOD_LABEL } from "../../lib/symbol";
import { shownVenue, venueLabel } from "../../lib/venue";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useKeepDateOnPeriodChange, useVenue } from "../../stores/ui";
import { ChartCellOverlays, type ChartOverlayClassNames } from "../grid/ChartCellOverlays";
import { attachController } from "../grid/controllers";
import type { ChartSource } from "../../api/savedSource";
import { useChartCellRuntime } from "../grid/useChartCellRuntime";
import { usePhoneStockStore } from "./store";

export const PHONE_STOCK_CELL_ID = windowId("phone-stock-chart");

const PHONE_CHART_OVERLAY_CLASSES: ChartOverlayClassNames = {
  keptBars: "phone-stock-chart-banner",
  olderError: "phone-stock-chart-alert",
  olderLoading: "phone-stock-chart-older",
  historyEnd: "phone-stock-chart-alert phone-stock-chart-end",
  errorWrap: "phone-stock-chart-error",
};

interface GatedSubscription {
  readonly open: () => () => void;
  close: (() => void) | null;
}

interface GatedChartSocket {
  readonly socket: MarketSocketLike;
  setLive(next: boolean): boolean;
}

function createGatedChartSocket(base: MarketSocketLike, initialLive: boolean): GatedChartSocket {
  let live = initialLive;
  const entries = new Set<GatedSubscription>();

  const track = (open: () => () => void): (() => void) => {
    const entry: GatedSubscription = { open, close: live ? open() : null };
    entries.add(entry);
    return () => {
      entries.delete(entry);
      entry.close?.();
      entry.close = null;
    };
  };

  const socket: MarketSocketLike = {
    subscribe: (key, handler) => track(() => base.subscribe(key, handler)),
    subscribeFeed: (request, handler) => track(() => base.subscribeFeed(request, handler)),
    watch: (listener) => base.watch(listener),
    setWatch: (symbols, venue) => base.setWatch(symbols, venue),
    onQuotes: (handler) => base.onQuotes(handler),
  };

  const setLive = (next: boolean): boolean => {
    if (next === live) return false;
    live = next;
    if (!next) {
      for (const entry of entries) {
        entry.close?.();
        entry.close = null;
      }
      return false;
    }
    for (const entry of entries) {
      if (entry.close === null) entry.close = entry.open();
    }
    return true;
  };

  return { socket, setLive };
}

export interface PhoneStockChartProps {
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly chartSettings: ChartSettings;
  readonly priceAlerts: readonly number[];
  readonly info: SymbolInfo | undefined;
  readonly previewName?: string;
  readonly liveActive: boolean;
  readonly drawingEditable: boolean;
  readonly status: CellStatus;
  readonly onStatus: (next: CellStatus) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenIndicators: () => void;
  readonly onSwitchToDaily: () => void;
}

export function PhoneStockChart({
  symbol,
  period,
  chartSettings,
  priceAlerts,
  info,
  previewName,
  liveActive,
  drawingEditable,
  status,
  onStatus,
  onOpenSearch,
  onOpenIndicators,
  onSwitchToDaily,
}: PhoneStockChartProps) {
  const appVenue = useVenue();
  const keepDateOnPeriodChange = useKeepDateOnPeriodChange();
  const venue = shownVenue(symbol, appVenue, info);

  const sectionEl = useRef<HTMLElement>(null);
  const chartEl = useRef<HTMLDivElement>(null);
  const ctl = useRef<ChartController | null>(null);
  const gatedSocketRef = useRef<GatedChartSocket | null>(null);
  const liveActiveRef = useRef(liveActive);
  liveActiveRef.current = liveActive;
  const [venueAnchor, setVenueAnchor] = useState<HTMLElement | null>(null);
  const [sourceAnchor, setSourceAnchor] = useState<HTMLElement | null>(null);
  const [source, setSource] = useState<ChartSource | null>(null);

  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onOpenIndicatorsRef = useRef(onOpenIndicators);
  onOpenIndicatorsRef.current = onOpenIndicators;

  useEffect(() => {
    const gated = createGatedChartSocket(marketSocket, liveActiveRef.current);
    gatedSocketRef.current = gated;
    const controller = new ChartController(chartEl.current!, {
      cellId: PHONE_STOCK_CELL_ID,
      tokens: readThemeTokens(),
      onStatus: (next) => onStatusRef.current(next),
      socket: gated.socket,
      onJumpBadge: (next) => useJumpBadgeStore.getState().setJumpBadge(PHONE_STOCK_CELL_ID, next),
      onNotice: (message) => useSelectionStore.getState().showToast(message),
      onIndicatorCommand: (id, command) => {
        const store = usePhoneStockStore.getState();
        if (command === "toggle") store.toggleIndicatorVisible(id);
        else if (command === "remove") store.removeIndicator(id);
        else if (command === "edit") onOpenIndicatorsRef.current();
      },
      onSource: setSource,
    });
    ctl.current = controller;
    setVenueAnchor(controller.venueAnchor);
    setSourceAnchor(controller.sourceAnchor);
    const detach = attachController(PHONE_STOCK_CELL_ID, controller);
    return () => {
      detach();
      useJumpBadgeStore.getState().clearJumpBadge(PHONE_STOCK_CELL_ID);
      controller.dispose();
      ctl.current = null;
      gatedSocketRef.current = null;
    };
  }, []);

  useDrawingSurface(ctl, PHONE_STOCK_CELL_ID, { symbol, period, editable: drawingEditable });

  useEffect(() => {
    const resumed = gatedSocketRef.current?.setLive(liveActive) ?? false;
    ctl.current?.setActive(liveActive);
    if (resumed && !ctl.current?.isTickReplayActive()) ctl.current?.reload();
  }, [liveActive]);

  useEffect(() => {
    ctl.current?.apply({
      symbol,
      venue,
      period,
      settings: chartSettings,
      info,
      keepDateOnPeriodChange,
    });
  }, [symbol, venue, period, chartSettings, info, keepDateOnPeriodChange]);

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
      <ChartCellOverlays
        venueAnchor={venueAnchor}
        venue={venue}
        appVenue={appVenue}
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
        classNames={PHONE_CHART_OVERLAY_CLASSES}
      />
    </section>
  );
}
