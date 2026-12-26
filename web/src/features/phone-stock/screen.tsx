import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { ChartSource } from "../../api/savedSource";
import { useSymbolInfo } from "../../api/queries";
import type { CellStatus } from "../../chart/ChartController";
import type { HoverBar } from "../../chart/chartTypes";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { PHONE_LANDSCAPE_QUERY, useMediaQuery } from "../../lib/media";
import { isIndexCode, isPeriod } from "../../lib/symbol";
import { formatBarTime, isIntraday } from "../../lib/time";
import { isVenue, shownVenue } from "../../lib/venue";
import { useDaySummary } from "../../stores/daySummary";
import { useDrawingSession } from "../../stores/drawingSession";
import { useJumpBadge } from "../../stores/jumpBadge";
import { useExpectedQuote } from "../../stores/liveExpected";
import { useUiStore, useVenue } from "../../stores/ui";
import {
  BookIcon,
  ChartIcon,
  CollapseIcon,
  InfoIcon,
  PenIcon,
  ProgramIcon,
} from "../../ui/icons";
import { PhonePeriodBar } from "../phone/PeriodChips";
import { PhoneBottomBar, type PhoneBottomBarItems } from "../phone-shell/PhoneBottomBar";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { registerPhoneChart } from "../surface/surfacePort";
import { useTickReplayMatch } from "../tick-replay/scope";
import { panelDomId, tabDomId } from "../ui/Tabs";
import { LandscapeBookStrip } from "./LandscapeBookStrip";
import { resolveStockListContext, stepStockListSymbol } from "./listNavigation";
import { PhoneChartLegendBar } from "./PhoneChartLegendBar";
import { PhoneChartToolbar } from "./PhoneChartToolbar";
import { PhoneIndicatorSheet } from "./PhoneIndicatorSheet";
import { PhonePriceAlertSheet } from "./PhonePriceAlertSheet";
import { PHONE_STOCK_CELL_ID, PhoneStockChart } from "./PhoneStockChart";
import { PhoneSymbolSwitchSheet } from "./PhoneSymbolSwitchSheet";
import { StockBookSection } from "./StockBookSection";
import { StockFlowSection } from "./StockFlowSection";
import { type DayRange, StockHeader } from "./StockHeader";
import { StockInfoSection } from "./StockInfoSection";
import { normalizeStockSection, type StockSectionId, usePhoneStockStore } from "./store";
import "./phoneStock.css";
import "./phoneStockSections.css";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const STOCK_TAB_ID_PREFIX = "phone-stock-tab";

const STOCK_BOTTOM_ITEMS: PhoneBottomBarItems<StockSectionId> = [
  { id: "chart", label: "차트", icon: <ChartIcon size={18} /> },
  { id: "book", label: "호가", icon: <BookIcon size={18} /> },
  { id: "flow", label: "수급", icon: <ProgramIcon size={18} /> },
  { id: "info", label: "정보", icon: <InfoIcon size={18} /> },
];

export default function PhoneStockScreen({
  active,
  liveActive,
  symbol,
  section,
  stockContext,
  menuOpen = false,
  menuButtonRef,
  forcePortrait: forcePortraitProp,
  onSetForcePortrait,
  onOpenStock,
  onSelectStockSymbol,
  onOpenMenu,
  onSetSection,
  onOpenSearch,
}: PhoneScreenProps) {
  const period = usePhoneShellStore((s) => s.period);
  const lastMinute = usePhoneShellStore((s) => s.lastMinute);
  const savedStockSection = usePhoneShellStore((s) => s.stockSection);
  const setSymbol = usePhoneShellStore((s) => s.setSymbol);
  const setPeriod = usePhoneShellStore((s) => s.setPeriod);
  const chartSettings = usePhoneStockStore((s) => s.chartSettings);
  const priceAlerts = usePhoneStockStore((s) => s.priceAlerts);
  const setScale = usePhoneStockStore((s) => s.setScale);

  const location = useLocation();
  const navigate = useNavigate();
  const info = useSymbolInfo(symbol).data;
  const appVenue = useVenue();
  const isIndex = isIndexCode(symbol);
  const effectiveVenue = shownVenue(symbol, appVenue, info);
  const isLandscapeViewport = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const drawingTool = useDrawingSession((s) => s.tool);

  const [localForcePortrait, setLocalForcePortrait] = useState(false);
  const [landscapeBookOpen, setLandscapeBookOpen] = useState(false);
  const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
  const [chartSource, setChartSource] = useState<ChartSource | null>(null);
  const [hoverBar, setHoverBar] = useState<HoverBar | null>(null);
  const [liveBookQuote, setLiveBookQuote] = useState<{
    readonly symbol: string;
    readonly price: number;
    readonly previousClose: number | null;
  } | null>(null);
  const [indicatorOpen, setIndicatorOpen] = useState(false);
  const [priceAlertOpen, setPriceAlertOpen] = useState(false);
  const [priceAlertSeed, setPriceAlertSeed] = useState<number | null>(null);
  const [symbolSwitchOpen, setSymbolSwitchOpen] = useState(false);

  const forcePortrait = forcePortraitProp ?? localForcePortrait;
  const setForcePortrait = onSetForcePortrait ?? setLocalForcePortrait;
  const isLandscape = isLandscapeViewport && !forcePortrait;
  const activeSection: StockSectionId =
    section !== null ? normalizeStockSection(section) : savedStockSection;
  const initialShowAllTrades = section === "trades";
  const showChartPane = isLandscape || activeSection === "chart";
  const [chartMounted, setChartMounted] = useState(showChartPane);

  useEffect(() => {
    if (showChartPane) setChartMounted(true);
  }, [showChartPane]);

  useEffect(() => {
    if (!isLandscapeViewport) {
      setForcePortrait(false);
      setLandscapeBookOpen(false);
    }
  }, [isLandscapeViewport, setForcePortrait]);

  useEffect(() => {
    if (!showChartPane) {
      useDrawingSession.getState().setTool(PHONE_STOCK_CELL_ID, null);
    }
  }, [showChartPane]);

  useEffect(
    () => () => {
      useDrawingSession.getState().setTool(PHONE_STOCK_CELL_ID, null);
    },
    [],
  );

  const drawingEditable = showChartPane && drawingTool !== null;

  useEffect(
    () =>
      registerPhoneChart({
        snapshot: {
          cellId: PHONE_STOCK_CELL_ID,
          symbol,
          period,
          scale: chartSettings.scale,
        },
        setPeriod,
        setScale,
        openIndicators: () => setIndicatorOpen(true),
      }),
    [symbol, period, chartSettings.scale, setPeriod, setScale],
  );

  useEffect(() => {
    setSymbol(symbol);
    setStatus({ kind: "loading" });
    setLiveBookQuote(null);
    useUiStore.getState().pushRecent(symbol);
  }, [symbol, setSymbol]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const hasLegacy = params.has("symbol") || params.has("period") || params.has("venue");
    if (!hasLegacy) return;
    const queryPeriod = params.get("period");
    if (queryPeriod && isPeriod(queryPeriod)) {
      setPeriod(queryPeriod);
    }
    const queryVenue = params.get("venue");
    if (queryVenue && isVenue(queryVenue)) {
      useUiStore.getState().setVenue(queryVenue);
    }
    const next = new URLSearchParams();
    next.set("screen", "stock");
    next.set("code", symbol);
    if (section) next.set("section", section);
    const queryList = params.get("list");
    if (queryList) next.set("list", queryList);
    navigate(`/?${next.toString()}`, { replace: true, state: location.state });
  }, [location.search, location.state, navigate, section, setPeriod, symbol]);

  const listContext = useMemo(
    () => resolveStockListContext(stockContext?.listSymbols, location.search, symbol),
    [stockContext?.listSymbols, location.search, symbol],
  );

  const handleSwipeStep = useCallback(
    (delta: -1 | 1) => {
      const nextSymbol = stepStockListSymbol(listContext, delta);
      if (nextSymbol === null) return;
      onOpenStock(nextSymbol, {
        section: activeSection,
        context: { listSymbols: listContext.symbols },
      });
    },
    [listContext, onOpenStock, activeSection],
  );

  const daySummary = useDaySummary(symbol, effectiveVenue ?? "combined", active && liveActive && !isIndex);

  const handleLiveBookPrice = useCallback(
    (price: number, prevClose: number | null) => {
      setLiveBookQuote((prev) =>
        prev !== null && prev.symbol === symbol && prev.price === price && prev.previousClose === prevClose
          ? prev
          : { symbol, price, previousClose: prevClose },
      );
    },
    [symbol],
  );

  const ready = status.kind === "ready" ? status : null;
  const activeBookQuote =
    activeSection === "book" && liveBookQuote?.symbol === symbol ? liveBookQuote : null;
  const currentPrice = showChartPane
    ? (ready ? ready.latest.c : (daySummary?.price ?? stockContext?.previewPrice ?? null))
    : (activeBookQuote?.price ?? daySummary?.price ?? ready?.latest.c ?? stockContext?.previewPrice ?? null);
  const dailyPreviousClose =
    showChartPane && period === "D"
      ? (ready?.prev?.c ?? daySummary?.previousClose ?? activeBookQuote?.previousClose ?? null)
      : (daySummary?.previousClose ?? activeBookQuote?.previousClose ?? ready?.prev?.c ?? null);
  const liveChange =
    currentPrice !== null && dailyPreviousClose !== null
      ? currentPrice - dailyPreviousClose
      : null;
  const liveRate =
    liveChange !== null && dailyPreviousClose !== null && dailyPreviousClose > 0
      ? (liveChange / dailyPreviousClose) * 100
      : (stockContext?.previewChangeRate ?? null);
  const tickReplay = useTickReplayMatch(PHONE_STOCK_CELL_ID, symbol);
  const expectedQuote = useExpectedQuote(symbol, effectiveVenue ?? "combined", active && liveActive && tickReplay === null);
  const chartInPastView = useJumpBadge(PHONE_STOCK_CELL_ID) !== null;
  const chartHidesExpected = showChartPane && (chartInPastView || chartSource?.origin === "saved");
  const expected = chartHidesExpected ? null : expectedQuote;
  const headPrice = expected?.price ?? currentPrice;
  const headChange = expected?.change ?? liveChange;
  const headRate = expected?.changeRate ?? liveRate;
  const headDir = headChange !== null ? direction(headChange) : headRate !== null ? direction(headRate) : "flat";

  const inspected = showChartPane ? hoverBar : null;
  const inspectedChange =
    inspected !== null && inspected.previousClose !== null ? inspected.bar.c - inspected.previousClose : null;
  const inspectedRate =
    inspectedChange !== null && inspected?.previousClose ? (inspectedChange / inspected.previousClose) * 100 : null;
  const stockHead =
    inspected === null
      ? { headPrice, headChange, headRate, headExpected: expected !== null, barTime: null }
      : {
          headPrice: inspected.bar.c,
          headChange: inspectedChange,
          headRate: inspectedRate,
          headExpected: false,
          barTime: formatBarTime(inspected.bar.t, period).slice(isIntraday(period) ? "YYYY-".length : 0),
        };

  const dayRange = useMemo<DayRange | null>(() => {
    if (
      daySummary &&
      daySummary.open !== null &&
      daySummary.high !== null &&
      daySummary.low !== null &&
      (currentPrice ?? daySummary.price) !== null
    ) {
      return {
        open: daySummary.open,
        high: daySummary.high,
        low: daySummary.low,
        price: (currentPrice ?? daySummary.price)!,
        prevClose: dailyPreviousClose,
      };
    }
    if (ready && period === "D") {
      return {
        open: ready.latest.o,
        high: ready.latest.h,
        low: ready.latest.l,
        price: ready.latest.c,
        prevClose: dailyPreviousClose,
      };
    }
    return null;
  }, [daySummary, currentPrice, dailyPreviousClose, ready, period]);

  const displayName = info?.name ?? stockContext?.previewName ?? symbol;

  useEffect(() => {
    if (currentPrice === null) return;
    usePhoneShellStore.getState().setLastStockQuote({
      symbol,
      name: displayName,
      price: currentPrice,
      changeRate: liveRate,
    });
  }, [symbol, displayName, currentPrice, liveRate]);

  const openPriceAlertWith = useCallback((price: number | null) => {
    setPriceAlertSeed(price);
    setPriceAlertOpen(true);
  }, []);

  const toggleDrawingTool = useCallback(() => {
    const session = useDrawingSession.getState();
    session.setTool(PHONE_STOCK_CELL_ID, session.tool === null ? "trendline" : null);
  }, []);

  const handleSelectSymbolFromSheet = useCallback(
    (nextCode: string) => {
      if (nextCode === symbol) return;
      if (onSelectStockSymbol) {
        onSelectStockSymbol(nextCode);
        return;
      }
      onOpenStock(nextCode, { section: activeSection });
    },
    [symbol, onSelectStockSymbol, onOpenStock, activeSection],
  );

  const symbolPriceAlerts = useMemo(
    () => priceAlerts.filter((item) => item.symbol === symbol).map((item) => item.price),
    [priceAlerts, symbol],
  );
  const symbolAlertCount = symbolPriceAlerts.length;

  return (
    <div
      className="phone-stock"
      data-phone-screen="stock"
      data-symbol={symbol}
      data-section={activeSection}
      data-landscape={isLandscape ? "true" : "false"}
    >
      {!isLandscape && (
        <StockHeader
          cellId={PHONE_STOCK_CELL_ID}
          symbol={symbol}
          info={info}
          activeSection={activeSection}
          {...stockHead}
          dayRange={dayRange}
          previewName={stockContext?.previewName}
          menuOpen={menuOpen}
          menuButtonRef={menuButtonRef}
          alertLineCount={symbolAlertCount}
          indicatorCount={chartSettings.indicators.length}
          swipeEnabled={listContext.swipeEnabled}
          listPositionLabel={listContext.positionLabel}
          onSwipeStep={handleSwipeStep}
          onOpenMenu={onOpenMenu}
          onOpenSearch={onOpenSearch}
          onOpenSymbolSwitch={() => setSymbolSwitchOpen(true)}
          onOpenPriceAlert={() => openPriceAlertWith(currentPrice)}
          onOpenIndicators={() => setIndicatorOpen(true)}
        />
      )}

      {isLandscape && (
        <div className="phone-stock-landscape-head" data-testid="phone-stock-landscape-head">
          <div className="phone-stock-landscape-symbol">
            <b className="truncate text-m font-[600]">{displayName}</b>
            {headPrice !== null && (
              <strong className="num text-m font-[600] text-text">
                {formatPrice(headPrice, isIndex)}
                {expected !== null && <span aria-hidden="true" title="예상체결가">*</span>}
              </strong>
            )}
            {expected !== null && <span className="sr-only">예상체결</span>}
            {headRate !== null && (
              <span className={`num text-xs font-[500] ${DIR_CLASS[headDir]}`}>
                {formatPercent(headRate)}
              </span>
            )}
          </div>
          <PhonePeriodBar
            cellId={PHONE_STOCK_CELL_ID}
            period={period}
            lastMinute={lastMinute}
            onSelectPeriod={setPeriod}
            onOpenIndicators={() => setIndicatorOpen(true)}
            indicatorCount={chartSettings.indicators.length}
            compact
            showCalendar={false}
            className="phone-stock-landscape-period"
          />
          <div className="phone-stock-landscape-tools">
            <button
              type="button"
              className="phone-period-icon-btn"
              aria-label="그리기"
              aria-pressed={drawingTool !== null}
              onClick={toggleDrawingTool}
            >
              <PenIcon size={16} />
            </button>
            {!isIndex && (
              <button
                type="button"
                className="phone-period-icon-btn"
                aria-label="호가 띠"
                aria-pressed={landscapeBookOpen}
                onClick={() => setLandscapeBookOpen((open) => !open)}
              >
                <BookIcon size={16} />
              </button>
            )}
            <button
              type="button"
              className="phone-period-icon-btn"
              aria-label="세로로"
              onClick={() => {
                setLandscapeBookOpen(false);
                setForcePortrait(true);
              }}
            >
              <CollapseIcon size={16} />
            </button>
          </div>
        </div>
      )}

      {chartMounted && (
        <div
          className="phone-stock-chart-pane"
          role={!isLandscape ? "tabpanel" : undefined}
          id={!isLandscape ? panelDomId(STOCK_TAB_ID_PREFIX, "chart") : undefined}
          aria-labelledby={!isLandscape ? tabDomId(STOCK_TAB_ID_PREFIX, "chart") : undefined}
          hidden={!showChartPane}
          inert={!showChartPane}
          data-testid="phone-stock-chart-pane"
        >
          {!isLandscape && (
            <PhoneChartLegendBar
              chartSettings={chartSettings}
              hoveredBar={hoverBar?.bar ?? null}
              isIndex={isIndex}
            />
          )}
          <main
            aria-label="칸"
            data-testid="phone-stock-chart-stage"
            className="phone-stock-chart-stage"
          >
            <PhoneStockChart
              symbol={symbol}
              period={period}
              chartSettings={chartSettings}
              priceAlerts={symbolPriceAlerts}
              info={info}
              previewName={stockContext?.previewName}
              active={active && showChartPane}
              liveActive={liveActive && showChartPane}
              drawingEditable={drawingEditable}
              status={status}
              onStatus={setStatus}
              source={chartSource}
              onSource={setChartSource}
              onOpenSearch={onOpenSearch}
              onOpenIndicators={() => setIndicatorOpen(true)}
              onSwitchToDaily={() => setPeriod("D")}
              onHoverBar={setHoverBar}
            />
            {isLandscape && landscapeBookOpen && !isIndex && (
              <LandscapeBookStrip
                key={`land-book-${symbol}`}
                code={symbol}
                liveActive={liveActive}
                onPriceLongPress={(price) => openPriceAlertWith(price)}
              />
            )}
          </main>
          {!isLandscape && (
            <PhoneChartToolbar
              cellId={PHONE_STOCK_CELL_ID}
              symbol={symbol}
              period={period}
              lastMinute={lastMinute}
              drawingActive={drawingTool !== null}
              onSelectPeriod={setPeriod}
              onToggleDrawing={toggleDrawingTool}
            />
          )}
        </div>
      )}

      {!isLandscape && activeSection !== "chart" && (
        <div
          className="phone-stock-tab-body"
          role="tabpanel"
          id={panelDomId(STOCK_TAB_ID_PREFIX, activeSection)}
          aria-labelledby={tabDomId(STOCK_TAB_ID_PREFIX, activeSection)}
        >
          {activeSection === "book" && (
            <StockBookSection
              key={`book-${symbol}`}
              cellId={PHONE_STOCK_CELL_ID}
              code={symbol}
              info={info}
              active={active}
              liveActive={liveActive}
              initialShowAllTrades={initialShowAllTrades}
              previousClose={dailyPreviousClose}
              daySummary={daySummary}
              onBackFromTrades={initialShowAllTrades ? () => onSetSection("book") : undefined}
              onLivePrice={handleLiveBookPrice}
              onSelectAlertPrice={(price) => openPriceAlertWith(price)}
            />
          )}
          {activeSection === "flow" && (
            <StockFlowSection
              key={`flow-${symbol}`}
              code={symbol}
              liveActive={liveActive}
            />
          )}
          {activeSection === "info" && (
            <StockInfoSection
              key={`info-${symbol}`}
              code={symbol}
              liveActive={liveActive}
              currentPrice={currentPrice}
            />
          )}
        </div>
      )}

      {!isLandscape && (
        <PhoneBottomBar
          label="종목 하단 메뉴"
          idPrefix={STOCK_TAB_ID_PREFIX}
          items={STOCK_BOTTOM_ITEMS}
          activeId={activeSection}
          onSelect={onSetSection}
        />
      )}

      <PhoneSymbolSwitchSheet
        open={symbolSwitchOpen}
        currentSymbol={symbol}
        onSelectSymbol={handleSelectSymbolFromSheet}
        onOpenSearch={onOpenSearch}
        onClose={() => setSymbolSwitchOpen(false)}
      />

      <PhoneIndicatorSheet
        open={indicatorOpen}
        onClose={() => setIndicatorOpen(false)}
      />

      <PhonePriceAlertSheet
        open={priceAlertOpen}
        symbol={symbol}
        symbolName={displayName}
        initialPrice={priceAlertSeed}
        onClose={() => setPriceAlertOpen(false)}
      />
    </div>
  );
}
