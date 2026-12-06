import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { MarketSocketLike } from "../../api/socket";
import { useFinancials } from "../../api/financials";
import { type CellStatus, ChartController } from "../../chart/ChartController";
import { useDrawingSurface } from "../../chart/drawings/useDrawingSurface";
import { financialRequest } from "../../chart/indicators/shown";
import type { ChartSettings } from "../../chart/settings";
import { readThemeTokens } from "../../chart/theme";
import { isIntraday } from "../../chart/time";
import { attachChartPageZoomGuard } from "../../chart/wheelZoomGuard";
import { windowId } from "../../layout/kinds";
import { isIndexCode, isMinutePeriod, PERIOD_LABEL } from "../../lib/symbol";
import { shownVenue, venueLabel } from "../../lib/venue";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useSymbolVi } from "../../stores/symbolVi";
import { useTickReplayStore } from "../../stores/tickReplay";
import { useKeepDateOnPeriodChange, useVenue } from "../../stores/ui";
import { replayPointScheduler } from "../book-replay/pointScheduler";
import { useBookReplayEnabled } from "../book-replay/useBookReplay";
import { type CellAction, cellErrorView, keptBarsView, olderErrorView } from "../grid/cellError";
import { CellState } from "../grid/CellState";
import { attachController } from "../grid/controllers";
import { SavedBadge } from "../grid/SavedBadge";
import type { ChartSource } from "../grid/savedSource";
import { beforeConnect, NOT_CONNECTED_FALLBACK } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { openSystemSettings } from "../system-settings/open";
import { useTickReplayMatch } from "../tick-replay/scope";
import { VenueFallbackBadge } from "../venue/VenuePicker";
import { usePhoneStockStore } from "./store";

export const PHONE_STOCK_CELL_ID = windowId("phone-stock-chart");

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
  status,
  onStatus,
  onOpenSearch,
  onOpenIndicators,
  onSwitchToDaily,
}: PhoneStockChartProps) {
  const appVenue = useVenue();
  const keepDateOnPeriodChange = useKeepDateOnPeriodChange();
  const venue = shownVenue(symbol, appVenue, info);
  const request = financialRequest(period, chartSettings);
  const financial = useFinancials(symbol, request.period, request.enabled);
  const krxVi = useSymbolVi(symbol, "krx");
  const nxtVi = useSymbolVi(symbol, "nxt");
  const viTimes = useMemo(() => {
    const times: UnixSeconds[] = [];
    if ((venue === null || venue === "combined" || venue === "krx") && krxVi?.triggeredAt != null) {
      times.push(krxVi.triggeredAt);
    }
    if ((venue === null || venue === "combined" || venue === "nxt") && nxtVi?.triggeredAt != null) {
      if (!times.includes(nxtVi.triggeredAt)) times.push(nxtVi.triggeredAt);
    }
    times.sort((a, b) => a - b);
    return times;
  }, [venue, krxVi?.triggeredAt, nxtVi?.triggeredAt]);

  const theme = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const replayEnabled = useBookReplayEnabled();
  const tickReplayActive = useTickReplayStore((s) => s.state.kind === "active");
  const tickReplay = useTickReplayMatch(PHONE_STOCK_CELL_ID, symbol);
  const exploreMode = replayEnabled && !tickReplayActive;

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

  useDrawingSurface(ctl, PHONE_STOCK_CELL_ID, { symbol, period });

  useEffect(() => {
    const section = sectionEl.current;
    if (!section) return;
    return attachChartPageZoomGuard(section);
  }, []);

  useEffect(() => {
    const resumed = gatedSocketRef.current?.setLive(liveActive) ?? false;
    ctl.current?.setActive(liveActive);
    if (resumed) ctl.current?.reload();
  }, [liveActive]);

  useEffect(() => {
    if (!exploreMode) {
      replayPointScheduler.cancel();
      useBookReplayStore.getState().clearHovered(PHONE_STOCK_CELL_ID);
      return;
    }
    const controller = ctl.current;
    if (!controller) return;
    const stock = !isIndexCode(symbol);
    const unsub = controller.subscribePointedBar((bar, close) => {
      if (bar === null) {
        useBookReplayStore.getState().clearHovered(PHONE_STOCK_CELL_ID);
        return;
      }
      if (!isIntraday(bar.period)) {
        useBookReplayStore.getState().clearHovered(PHONE_STOCK_CELL_ID);
      } else if (stock) {
        useBookReplayStore.getState().setHovered({ cellId: PHONE_STOCK_CELL_ID, symbol, bar, close });
      }
      replayPointScheduler.push(symbol, bar, close, PHONE_STOCK_CELL_ID);
    });
    return () => {
      unsub();
      useBookReplayStore.getState().clearHovered(PHONE_STOCK_CELL_ID);
    };
  }, [exploreMode, symbol]);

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
    const controller = ctl.current;
    if (!controller) return;
    if (tickReplay !== null && isMinutePeriod(period) && tickReplay.session !== null && tickReplay.engine !== null) {
      controller.setTickReplay({
        session: tickReplay.session,
        engine: tickReplay.engine,
        isArchive: tickReplay.isArchive,
      });
    } else {
      controller.setTickReplay(null);
    }
  }, [tickReplay?.session, tickReplay?.engine, tickReplay?.isArchive, period]);

  useEffect(() => {
    ctl.current?.setFinancials(financial.data ?? null, financial.error ? "재무자료 조회 실패" : undefined);
  }, [symbol, period, financial.data, financial.error]);

  useEffect(() => {
    ctl.current?.setViTimes(viTimes);
  }, [viTimes]);

  useEffect(() => {
    ctl.current?.setPriceAlerts(priceAlerts);
  }, [priceAlerts]);

  useEffect(() => {
    ctl.current?.setTheme(readThemeTokens());
  }, [theme]);

  const link = useKiwoomLinkStore((s) => s.status);
  const refusedBeforeConnect = status.kind === "error" && status.error.reason === "not_connected";
  const notice = beforeConnect(link) ?? (refusedBeforeConnect && link === null ? NOT_CONNECTED_FALLBACK : null);
  const connected = link?.state === "connected";
  const failedRef = useRef(false);
  failedRef.current = status.kind === "error" || (status.kind === "ready" && Boolean(status.refreshError));

  useEffect(() => {
    if (connected && failedRef.current) ctl.current?.reload();
  }, [connected]);

  const name = info?.name ?? previewName ?? symbol;
  const tickReplayAttached =
    tickReplay !== null && isMinutePeriod(period) && tickReplay.session !== null && tickReplay.engine !== null;
  const showLoading = status.kind === "loading" && !tickReplayAttached;
  const error =
    status.kind === "error" && notice === null && !tickReplayAttached ? cellErrorView(status.error, symbol) : null;
  const olderError = status.kind === "ready" && status.olderError ? olderErrorView(status.olderError, symbol) : null;
  const keptBars =
    status.kind === "ready" && status.refreshError && notice === null
      ? keptBarsView(status.refreshError, symbol)
      : null;

  const runCellAction = (action: CellAction) => {
    if (action === "retry") ctl.current?.reload();
    else if (action === "search") onOpenSearch();
    else openSystemSettings("kiwoom");
  };

  return (
    <section
      ref={sectionEl}
      data-cell={PHONE_STOCK_CELL_ID}
      tabIndex={0}
      aria-label={`칸 1: ${[name, venueLabel(symbol, venue), PERIOD_LABEL[period]].filter(Boolean).join(" ")}`}
      aria-busy={showLoading}
      className="phone-stock-chart-cell"
    >
      <div ref={chartEl} className="phone-stock-chart-canvas" />
      {venueAnchor && venue !== null && venue !== appVenue && createPortal(<VenueFallbackBadge />, venueAnchor)}
      {sourceAnchor && source !== null && createPortal(<SavedBadge source={source} />, sourceAnchor)}
      {showLoading && (
        <div
          role="status"
          aria-label="차트 불러오는 중"
          className="chart-loading-cover pointer-events-none absolute inset-0 z-[15] grid place-items-center"
        >
          <span className="chart-loading-label text-s text-text-3">차트 불러오는 중</span>
        </div>
      )}
      {keptBars && (
        <div
          role="alert"
          data-testid="cell-kept-bars"
          className="phone-stock-chart-banner"
        >
          <p className="min-w-0 flex-1">{keptBars.text}</p>
          {keptBars.retry && (
            <button type="button" className="btn btn-sm flex-none" onClick={() => ctl.current?.reload()}>
              다시 시도
            </button>
          )}
        </div>
      )}
      {olderError && (
        <div role="alert" className="phone-stock-chart-alert">
          <p>{olderError.text}</p>
          {olderError.retry && (
            <button type="button" className="btn-primary" onClick={() => ctl.current?.retryOlder()}>
              다시 시도
            </button>
          )}
        </div>
      )}
      {status.kind === "ready" && status.olderLoading && (
        <div className="phone-stock-chart-older" role="status">
          과거 봉을 불러오는 중입니다
        </div>
      )}
      {status.kind === "ready" && status.intradayEnd && (
        <div role="status" className="phone-stock-chart-alert">
          <p>분봉은 최근 1년까지 볼 수 있습니다. 더 과거는 일봉으로 보세요</p>
          <button type="button" className="btn btn-sm" onClick={onSwitchToDaily}>
            일봉으로 보기
          </button>
        </div>
      )}
      {error && (
        <div className="phone-stock-chart-error">
          <CellState view={error} onAction={runCellAction} />
        </div>
      )}
      {notice && <BeforeConnectCard notice={notice} />}
    </section>
  );
}
