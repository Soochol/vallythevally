import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Period } from "../../api/generated/Period";
import { useSymbolInfo } from "../../api/queries";
import type { CellStatus } from "../../chart/ChartController";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { PHONE_LANDSCAPE_QUERY, useMediaQuery } from "../../lib/media";
import { isIndexCode, isPeriod, MINUTE_PERIODS, PERIOD_LABEL } from "../../lib/symbol";
import { isVenue } from "../../lib/venue";
import { useDrawingSession } from "../../stores/drawingSession";
import { useUiStore } from "../../stores/ui";
import {
  BookIcon,
  ChevronIcon,
  CloseIcon,
  CollapseIcon,
  ExpandIcon,
  IndicatorIcon,
  MenuIcon,
  PenIcon,
} from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { PhonePeriodBar } from "../phone/PeriodChips";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { type ConsensusAxisPoint, SectionTabs } from "../phone-ui";
import { registerPhoneChart } from "../surface/surfacePort";
import { LandscapeBookStrip } from "./LandscapeBookStrip";
import { resolveStockListContext, stepStockListSymbol } from "./listNavigation";
import { PhoneIndicatorSheet } from "./PhoneIndicatorSheet";
import { PhonePriceAlertSheet } from "./PhonePriceAlertSheet";
import { PHONE_STOCK_CELL_ID, PhoneStockChart } from "./PhoneStockChart";
import { StockActionBar } from "./StockActionBar";
import { StockBookSection } from "./StockBookSection";
import { StockFlowSection } from "./StockFlowSection";
import { StockHeader } from "./StockHeader";
import { StockInfoSection } from "./StockInfoSection";
import { StockTradesSection } from "./StockTradesSection";
import {
  type ChartHeightTier,
  isStockSectionId,
  type StockSectionId,
  usePhoneStockStore,
} from "./store";
import "./phoneStock.css";
import "./phoneStockSections.css";

const SECTION_ITEMS = [
  { id: "book", label: "호가" },
  { id: "trades", label: "체결" },
  { id: "flow", label: "수급" },
  { id: "info", label: "정보" },
] as const satisfies readonly { readonly id: StockSectionId; readonly label: string }[];

const FULL_CHART_PERIODS: readonly Period[] = [...MINUTE_PERIODS, "D", "W", "M", "Q", "Y"];

const HANDLE_DRAG_THRESHOLD = 36;
const HEIGHT_LABELS: Readonly<Record<ChartHeightTier, string>> = {
  collapsed: "차트 접힘 · 10단 호가",
  default: "차트 기본 · 5단 호가",
  expanded: "차트 크게",
};

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;

export default function PhoneStockScreen({
  active,
  liveActive,
  symbol,
  section,
  stockContext,
  mode = "page",
  forcePortrait: forcePortraitProp,
  onSetForcePortrait,
  onOpenStock,
  onOpenChart,
  onCloseChart,
  onOpenMenu,
  onSetSection,
  onOpenSearch,
}: PhoneScreenProps) {
  const period = usePhoneShellStore((s) => s.period);
  const lastMinute = usePhoneShellStore((s) => s.lastMinute);
  const setSymbol = usePhoneShellStore((s) => s.setSymbol);
  const setPeriod = usePhoneShellStore((s) => s.setPeriod);
  const chartSettings = usePhoneStockStore((s) => s.chartSettings);
  const chartHeight = usePhoneStockStore((s) => s.chartHeight);
  const priceAlerts = usePhoneStockStore((s) => s.priceAlerts);
  const setScale = usePhoneStockStore((s) => s.setScale);
  const setChartHeight = usePhoneStockStore((s) => s.setChartHeight);
  const stepChartHeight = usePhoneStockStore((s) => s.stepChartHeight);
  const cycleChartHeight = usePhoneStockStore((s) => s.cycleChartHeight);

  const location = useLocation();
  const navigate = useNavigate();
  const info = useSymbolInfo(symbol).data;
  const isIndex = isIndexCode(symbol);
  const isLandscapeViewport = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const drawingTool = useDrawingSession((s) => s.tool);
  const [localForcePortrait, setLocalForcePortrait] = useState(false);
  const [landscapeBookOpen, setLandscapeBookOpen] = useState(false);
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
  const [consensusAxes, setConsensusAxes] = useState<readonly ConsensusAxisPoint[] | undefined>(undefined);
  const [indicatorOpen, setIndicatorOpen] = useState(false);
  const [priceAlertOpen, setPriceAlertOpen] = useState(false);
  const [priceAlertSeed, setPriceAlertSeed] = useState<number | null>(null);
  const dragStartY = useRef<number | null>(null);
  const draggedHandle = useRef(false);
  const periodMenuRootRef = useRef<HTMLDivElement | null>(null);
  const periodBtnRef = useRef<HTMLButtonElement | null>(null);

  const forcePortrait = forcePortraitProp ?? localForcePortrait;
  const setForcePortrait = onSetForcePortrait ?? setLocalForcePortrait;
  const isFullChart = mode === "chart";
  const isLandscape = isLandscapeViewport && !forcePortrait;
  const showFullChartChrome = isFullChart && !isLandscape;
  const showStockPageChrome = !isFullChart && !isLandscape;

  useEffect(() => {
    if (!isLandscapeViewport) {
      setForcePortrait(false);
      setLandscapeBookOpen(false);
    }
  }, [isLandscapeViewport, setForcePortrait]);

  useEffect(() => {
    if (!showFullChartChrome) {
      setPeriodMenuOpen(false);
    }
  }, [showFullChartChrome]);

  useEffect(() => {
    if (!isLandscape && !isFullChart) {
      useDrawingSession.getState().setTool(PHONE_STOCK_CELL_ID, null);
    }
  }, [isLandscape, isFullChart]);

  useEffect(
    () => () => {
      useDrawingSession.getState().setTool(PHONE_STOCK_CELL_ID, null);
    },
    [],
  );

  const drawingEditable = (isLandscape || isFullChart) && drawingTool !== null;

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

  const activeSection: StockSectionId = isStockSectionId(section)
    ? section
    : isIndex
      ? "info"
      : "book";

  useEffect(() => {
    setSymbol(symbol);
    setConsensusAxes(undefined);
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
    next.set("screen", isFullChart ? "chart" : "stock");
    next.set("code", symbol);
    if (section) next.set("section", section);
    const queryList = params.get("list");
    if (queryList) next.set("list", queryList);
    navigate(`/?${next.toString()}`, { replace: true, state: location.state });
  }, [location.search, location.state, navigate, section, setPeriod, symbol, isFullChart]);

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

  const ready = status.kind === "ready" ? status : null;
  const currentPrice = ready ? ready.latest.c : (stockContext?.previewPrice ?? null);
  const previousClose = ready?.prev ? ready.prev.c : null;
  const liveChange = ready?.prev ? ready.latest.c - ready.prev.c : null;
  const liveRate =
    ready?.prev && ready.prev.c > 0
      ? ((ready.latest.c - ready.prev.c) / ready.prev.c) * 100
      : (stockContext?.previewChangeRate ?? null);
  const priceDir = liveChange !== null ? direction(liveChange) : liveRate !== null ? direction(liveRate) : "flat";

  const bookDepth: 5 | 10 = chartHeight === "collapsed" ? 10 : 5;
  const toggleBookDepth = useCallback(() => {
    setChartHeight(chartHeight === "collapsed" ? "default" : "collapsed");
  }, [chartHeight, setChartHeight]);

  const openPriceAlertWith = useCallback((price: number | null) => {
    setPriceAlertSeed(price);
    setPriceAlertOpen(true);
  }, []);

  const handleHandlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    dragStartY.current = event.clientY;
    draggedHandle.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleHandlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (dragStartY.current === null) return;
    const dy = event.clientY - dragStartY.current;
    if (Math.abs(dy) < HANDLE_DRAG_THRESHOLD) return;
    draggedHandle.current = true;
    dragStartY.current = event.clientY;
    stepChartHeight(dy < 0 ? "up" : "down");
  };

  const handleHandlePointerEnd = () => {
    dragStartY.current = null;
  };

  const handleHandleClick = () => {
    if (draggedHandle.current) {
      draggedHandle.current = false;
      return;
    }
    cycleChartHeight();
  };

  const displayName = info?.name ?? stockContext?.previewName ?? symbol;
  const symbolPriceAlerts = useMemo(
    () => priceAlerts.filter((item) => item.symbol === symbol).map((item) => item.price),
    [priceAlerts, symbol],
  );
  const symbolAlertCount = symbolPriceAlerts.length;

  const fullChartPeriodItems = useMemo<readonly MenuItem[]>(
    () =>
      FULL_CHART_PERIODS.map((candidate): MenuItem => ({
        kind: "radio",
        label: PERIOD_LABEL[candidate],
        value: candidate,
        checked: period === candidate,
        onSelect: () => {
          setPeriod(candidate);
          setPeriodMenuOpen(false);
        },
      })),
    [period, setPeriod],
  );

  return (
    <div
      className="phone-stock"
      data-phone-screen="stock"
      data-symbol={symbol}
      data-landscape={isLandscape ? "true" : "false"}
      data-full-chart={isFullChart ? "true" : "false"}
    >
      {showStockPageChrome && (
        <StockHeader
          cellId={PHONE_STOCK_CELL_ID}
          symbol={symbol}
          info={info}
          status={status}
          previewName={stockContext?.previewName}
          previewPrice={stockContext?.previewPrice}
          previewChangeRate={stockContext?.previewChangeRate}
          consensusAxes={consensusAxes}
          swipeEnabled={listContext.swipeEnabled}
          listPositionLabel={listContext.positionLabel}
          onSwipeStep={handleSwipeStep}
          onOpenSearch={onOpenSearch}
        />
      )}

      {isLandscape ? (
        <div className="phone-stock-landscape-head" data-testid="phone-stock-landscape-head">
          <div className="phone-stock-landscape-symbol">
            <b className="truncate text-m font-[600]">{displayName}</b>
            {currentPrice !== null && (
              <strong className="num text-m font-[600] text-text">
                {formatPrice(currentPrice, isIndex)}
              </strong>
            )}
            {liveRate !== null && (
              <span className={`num text-xs font-[500] ${DIR_CLASS[priceDir]}`}>
                {formatPercent(liveRate)}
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
              onClick={() => {
                useDrawingSession
                  .getState()
                  .setTool(PHONE_STOCK_CELL_ID, drawingTool === null ? "trendline" : null);
              }}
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
      ) : showFullChartChrome ? (
        <div className="phone-stock-fullchart-bar" data-testid="phone-full-chart-head">
          <button
            type="button"
            className="phone-stock-icon-btn"
            aria-label="메뉴"
            aria-haspopup="dialog"
            data-testid="phone-menu-button"
            onClick={onOpenMenu}
          >
            <MenuIcon size={20} />
          </button>
          <button
            type="button"
            className="phone-stock-fullchart-symbol"
            data-testid="phone-full-chart-symbol"
            aria-haspopup="dialog"
            onClick={onOpenSearch}
          >
            <span className="truncate">{displayName}</span>
          </button>
          <div ref={periodMenuRootRef} className="phone-stock-fullchart-period-wrap">
            <button
              ref={periodBtnRef}
              type="button"
              className="phone-stock-fullchart-chip"
              data-testid="phone-full-chart-period"
              aria-label={`주기 ${PERIOD_LABEL[period]}`}
              aria-haspopup="menu"
              aria-expanded={periodMenuOpen}
              onClick={() => setPeriodMenuOpen((prev) => !prev)}
            >
              <span className="num">{PERIOD_LABEL[period]}</span>
              <ChevronIcon size={10} />
            </button>
            {periodMenuOpen && (
              <Menu
                root={periodMenuRootRef}
                placement="bottom"
                label="봉 주기"
                items={fullChartPeriodItems}
                onClose={(restore) => {
                  setPeriodMenuOpen(false);
                  if (restore) periodBtnRef.current?.focus();
                }}
                className="fixed max-h-[70vh] overflow-auto"
              />
            )}
          </div>
          <button
            type="button"
            className="phone-stock-icon-btn phone-stock-fullchart-ind"
            aria-label="지표"
            aria-haspopup="dialog"
            onClick={() => setIndicatorOpen(true)}
          >
            <IndicatorIcon size={16} />
            {chartSettings.indicators.length > 0 && (
              <span className="num phone-period-ind-count">{chartSettings.indicators.length}</span>
            )}
          </button>
          <button
            type="button"
            className="phone-stock-icon-btn phone-stock-fullchart-draw"
            aria-label="그리기"
            aria-pressed={drawingTool !== null}
            onClick={() => {
              useDrawingSession
                .getState()
                .setTool(PHONE_STOCK_CELL_ID, drawingTool === null ? "trendline" : null);
            }}
          >
            <PenIcon size={16} />
          </button>
          <button
            type="button"
            className="phone-stock-icon-btn"
            aria-label="전체 차트 닫기"
            onClick={onCloseChart}
          >
            <CloseIcon size={18} />
          </button>
        </div>
      ) : (
        <PhonePeriodBar
          cellId={PHONE_STOCK_CELL_ID}
          period={period}
          lastMinute={lastMinute}
          onSelectPeriod={setPeriod}
          onOpenIndicators={() => setIndicatorOpen(true)}
          indicatorCount={chartSettings.indicators.length}
          className="phone-stock-portrait-period"
        />
      )}

      <main
        aria-label="칸"
        data-testid="phone-stock-chart-stage"
        data-chart-height={chartHeight}
        className="phone-stock-chart-stage"
      >
        <PhoneStockChart
          symbol={symbol}
          period={period}
          chartSettings={chartSettings}
          priceAlerts={symbolPriceAlerts}
          info={info}
          previewName={stockContext?.previewName}
          active={active}
          liveActive={liveActive}
          drawingEditable={drawingEditable}
          status={status}
          onStatus={setStatus}
          onOpenSearch={onOpenSearch}
          onOpenIndicators={() => setIndicatorOpen(true)}
          onSwitchToDaily={() => setPeriod("D")}
        />
        {showStockPageChrome && (
          <button
            type="button"
            className="phone-stock-fullchart-btn"
            data-testid="phone-open-full-chart"
            aria-label="전체 차트"
            onClick={() => onOpenChart(symbol)}
          >
            <ExpandIcon size={14} />
            <span>전체 차트</span>
          </button>
        )}
        {isLandscape && landscapeBookOpen && !isIndex && (
          <LandscapeBookStrip
            key={`land-book-${symbol}`}
            code={symbol}
            liveActive={liveActive}
            onPriceLongPress={(price) => openPriceAlertWith(price)}
          />
        )}
      </main>

      {showStockPageChrome && (
        <>
          <div className="phone-stock-handle-row">
            <button
              type="button"
              data-testid="phone-stock-chart-handle"
              aria-label={`차트 높이 조절 (${HEIGHT_LABELS[chartHeight]})`}
              className="phone-stock-handle"
              onPointerDown={handleHandlePointerDown}
              onPointerMove={handleHandlePointerMove}
              onPointerUp={handleHandlePointerEnd}
              onPointerCancel={handleHandlePointerEnd}
              onClick={handleHandleClick}
            >
              <span aria-hidden="true" className="phone-stock-handle-pill" />
              <span>{HEIGHT_LABELS[chartHeight]}</span>
            </button>
          </div>

          <SectionTabs
            label="종목 구획"
            idPrefix="phone-stock-sec"
            items={SECTION_ITEMS}
            value={activeSection}
            onChange={onSetSection}
            className="phone-stock-sections"
            panelClassName="phone-stock-section-panel"
          >
            {activeSection === "book" && (
              <StockBookSection
                key={`book-${symbol}`}
                cellId={PHONE_STOCK_CELL_ID}
                code={symbol}
                info={info}
                liveActive={liveActive}
                depth={bookDepth}
                onToggleDepth={toggleBookDepth}
                onPriceLongPress={(price) => openPriceAlertWith(price)}
              />
            )}
            {activeSection === "trades" && (
              <StockTradesSection
                key={`trades-${symbol}`}
                cellId={PHONE_STOCK_CELL_ID}
                code={symbol}
                active={active}
                liveActive={liveActive}
                previousClose={previousClose}
              />
            )}
            {activeSection === "flow" && (
              <StockFlowSection
                key={`flow-${symbol}`}
                code={symbol}
                liveActive={liveActive}
                onConsensusChange={setConsensusAxes}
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
          </SectionTabs>

          <StockActionBar
            symbol={symbol}
            info={info}
            alertLineCount={symbolAlertCount}
            onOpenPriceAlert={() => openPriceAlertWith(currentPrice)}
          />
        </>
      )}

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
