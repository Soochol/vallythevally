import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePreMarketCompare, usePreMarketDays } from "../../api/premarket";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { useFeedLink } from "../../stores/kiwoomLink";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { resolveHistoryEdge } from "../history-edge/historyEdge";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { FeedConnectGate, UnlinkedEmptyState, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { Popover } from "../overlay/Popover";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Notice } from "../ui/Notice";
import { useWindowVisible } from "../workspace/windowVisibility";
import { DateListPane } from "./DateListPane";
import {
  formatSecOfDay,
  formatSignedPct,
  formatVolumeValue,
  formatWon,
  kstYyyymmdd,
  pointVolumeValue,
  resolveFocusDayMeta,
  selectRangeDates,
  valueTone,
  type CompareRange,
  type VolumeUnit,
} from "./logic";
import { OverlayChart } from "./OverlayChart";
import "./premarket.css";
import { linkUserText } from "../status/linkText";

interface SymbolDateState {
  readonly symbol: SymbolCode;
  readonly date: string;
}

export function PreMarketWindow({ id }: { id: WindowId }) {
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const linkedSymbol = useLinkedSymbol(id);
  const stockSymbol = linkedSymbol !== null && !isIndexCode(linkedSymbol) ? linkedSymbol : null;
  const symbolInfo = useSymbolInfo(stockSymbol);

  const [range, setRange] = useState<CompareRange>(10);
  const [unit, setUnit] = useState<VolumeUnit>("qty");
  const [helpOpen, setHelpOpen] = useState(false);
  const [hoveredBySymbol, setHoveredBySymbol] = useState<SymbolDateState | null>(null);
  const [pinnedBySymbol, setPinnedBySymbol] = useState<SymbolDateState | null>(null);
  const helpBtnRef = useRef<HTMLButtonElement>(null);

  const windowVisible = useWindowVisible();
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const todayKst = kstYyyymmdd(serverNow(serverTimeOrigin));
  const daysQuery = usePreMarketDays(stockSymbol, windowVisible);
  const availableDays = daysQuery.data?.days ?? [];

  const rangeDates = useMemo(
    () => (stockSymbol === null ? [] : selectRangeDates(availableDays, range)),
    [stockSymbol, availableDays, range],
  );

  const compareQuery = usePreMarketCompare(stockSymbol, rangeDates, windowVisible);
  const series = compareQuery.data?.series ?? [];
  const focusSeries = series[series.length - 1] ?? null;
  const focusDate = focusSeries?.date ?? rangeDates[rangeDates.length - 1] ?? null;
  const pastCount = Math.max(0, series.length - 1);
  const lastFocusPt = focusSeries?.points[focusSeries.points.length - 1] ?? null;
  const focusMeta = useMemo(
    () => resolveFocusDayMeta(focusDate, todayKst, pastCount),
    [focusDate, todayKst, pastCount],
  );

  const hoveredDate = useMemo(() => {
    if (stockSymbol === null || hoveredBySymbol === null || hoveredBySymbol.symbol !== stockSymbol) return null;
    if (hoveredBySymbol.date === focusDate || !rangeDates.includes(hoveredBySymbol.date)) return null;
    return hoveredBySymbol.date;
  }, [stockSymbol, hoveredBySymbol, focusDate, rangeDates]);

  const pinnedDate = useMemo(() => {
    if (stockSymbol === null || pinnedBySymbol === null || pinnedBySymbol.symbol !== stockSymbol) return null;
    if (pinnedBySymbol.date === focusDate || !rangeDates.includes(pinnedBySymbol.date)) return null;
    return pinnedBySymbol.date;
  }, [stockSymbol, pinnedBySymbol, focusDate, rangeDates]);

  const effectiveCompareDate = hoveredDate ?? pinnedDate;
  const compareSeries = useMemo(
    () => (effectiveCompareDate === null ? null : series.find((item) => item.date === effectiveCompareDate) ?? null),
    [effectiveCompareDate, series],
  );
  const isShowingPinned = hoveredDate === null && pinnedDate !== null && compareSeries !== null;

  const handleHoverDate = useCallback(
    (date: string | null) => {
      if (stockSymbol === null || date === null) {
        setHoveredBySymbol(null);
        return;
      }
      setHoveredBySymbol((prev) =>
        prev !== null && prev.symbol === stockSymbol && prev.date === date ? prev : { symbol: stockSymbol, date },
      );
    },
    [stockSymbol],
  );

  const handleTogglePin = useCallback(
    (date: string) => {
      if (stockSymbol === null) return;
      setPinnedBySymbol((prev) =>
        prev !== null && prev.symbol === stockSymbol && prev.date === date ? null : { symbol: stockSymbol, date },
      );
    },
    [stockSymbol],
  );

  const handleClearPin = useCallback(() => {
    setPinnedBySymbol(null);
  }, []);

  useEffect(() => {
    if ((pinnedDate === null && hoveredDate === null) || helpOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinnedBySymbol(null);
        setHoveredBySymbol(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pinnedDate, hoveredDate, helpOpen]);

  const error = daysQuery.error?.message ?? compareQuery.error?.message ?? null;
  const loading = daysQuery.isLoading || compareQuery.isLoading;
  const switchingRange = compareQuery.isPlaceholderData && compareQuery.isFetching;
  const isFocusPending = focusSeries !== null && focusSeries.source === "flow" && lastFocusPt === null;
  const isFocusLive = focusSeries !== null && focusSeries.source === "flow" && lastFocusPt !== null;
  const retry = () => {
    void daysQuery.refetch();
    void compareQuery.refetch();
  };

  return (
    <div
      className="pm"
      data-testid="premarket-window"
      data-symbol={stockSymbol ?? ""}
    >
      <div className="pm-head">
        <div className="pm-head-left">
          <InlineSymbolInput
            windowId={id}
            code={stockSymbol}
            name={symbolInfo.data?.name ?? null}
            placeholder="종목 미선택"
            className="pm-sym-name"
            testId="premarket-symbol-name"
          />

          {focusSeries && lastFocusPt ? (
            <div className="pm-head-metrics" data-testid="premarket-head-metrics">
              <span className="pm-head-div" aria-hidden="true" />
              {!focusMeta.isActualToday && focusMeta.shortDate !== "" && (
                <span className="pm-head-date" data-testid="premarket-focus-date">
                  {focusMeta.shortDate}
                </span>
              )}
              <span className="pm-hero-price">
                <span className="pm-hero-pct pm-val" data-tone={valueTone(lastFocusPt.expectedReturnPct)}>
                  {formatSignedPct(lastFocusPt.expectedReturnPct)}
                </span>
                <span className="pm-hero-won">{formatWon(lastFocusPt.expectedPriceWon)}원</span>
              </span>
              <span className="pm-head-div pm-head-div-vol" aria-hidden="true" />
              <span className="pm-hero-vol">
                <span className="pm-head-val pm-val" data-tone="accent">
                  {formatVolumeValue(pointVolumeValue(lastFocusPt, unit), unit)}
                </span>
              </span>
              {isFocusLive && (
                <span className="ui-badge pm-badge" data-tone="accent" data-testid="premarket-live-badge">
                  <span className="pm-live-dot" aria-hidden="true" />
                  <span>{formatSecOfDay(lastFocusPt.secOfDay, false)}</span>
                </span>
              )}
            </div>
          ) : isFocusPending ? (
            <div className="pm-head-metrics" data-testid="premarket-head-metrics">
              <span className="pm-head-div" aria-hidden="true" />
              <span className="ui-badge pm-badge" data-tone="neutral" data-testid="premarket-pending-badge">
                <span className="pm-live-dot" aria-hidden="true" />
                <span>08:50 대기</span>
              </span>
            </div>
          ) : null}
        </div>

        {stockSymbol !== null && rangeDates.length > 0 && (
          <div className="pm-head-controls">
            <div className="ui-seg" data-size="xs" role="group" aria-label="비교 기간">
              <button
                type="button"
                className="ui-seg-item"
                data-testid="premarket-range-5"
                aria-pressed={range === 5}
                onClick={() => setRange(5)}
              >
                5일
              </button>
              <button
                type="button"
                className="ui-seg-item"
                data-testid="premarket-range-10"
                aria-pressed={range === 10}
                onClick={() => setRange(10)}
              >
                2주
              </button>
            </div>

            <div className="ui-seg" data-size="xs" role="group" aria-label="물량 단위">
              <button
                type="button"
                className="ui-seg-item"
                data-testid="premarket-unit-qty"
                aria-pressed={unit === "qty"}
                onClick={() => setUnit("qty")}
              >
                주
              </button>
              <button
                type="button"
                className="ui-seg-item"
                data-testid="premarket-unit-turnover"
                aria-pressed={unit === "turnover"}
                onClick={() => setUnit("turnover")}
              >
                억
              </button>
            </div>

            <button
              ref={helpBtnRef}
              type="button"
              className="pm-help-btn"
              data-testid="premarket-help-btn"
              aria-label="범위 밴드 설명"
              aria-expanded={helpOpen}
              onClick={() => setHelpOpen((prev) => !prev)}
            >
              ?
            </button>

            {helpOpen && (
              <Popover
                solid
                anchor={helpBtnRef}
                releasesClick={(target) => helpBtnRef.current?.contains(target) === true}
                onClose={() => setHelpOpen(false)}
                role="dialog"
                aria-label="장전 동시호가 차트 범례"
                className="pm-help-popover"
                data-testid="premarket-help-popover"
              >
                <div className="pm-help-title">
                  {focusMeta.helpTitle}
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-band" data-tier="outer" aria-hidden="true" />
                  <span>과거 전체 범위 (최저~최고)</span>
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-band" data-tier="inner" aria-hidden="true" />
                  <span>과거 평소 구간 (25~75%)</span>
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-line" data-kind="price" data-state="above" aria-hidden="true" />
                  <span>과거 최고 돌파 (예상가)</span>
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-line" data-kind="vol" data-state="above" aria-hidden="true" />
                  <span>과거 최고 돌파 (예상물량)</span>
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-line" data-kind="price" data-state="inside" aria-hidden="true" />
                  <span>과거 범위 내</span>
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-line" data-kind="price" data-state="below" aria-hidden="true" />
                  <span>과거 최저 하회</span>
                </div>
                <div className="pm-help-row">
                  <span className="pm-swatch-line" data-kind="compare" aria-hidden="true" />
                  <span>선택·호버 과거일 비교 선</span>
                </div>
              </Popover>
            )}
          </div>
        )}
      </div>

      {linkedSymbol === null ? (
        <UnlinkedEmptyState id={id} />
      ) : stockSymbol === null ? (
        <EmptyState title="주식을 선택하면 장전 예상체결 추이를 볼 수 있습니다" />
      ) : error !== null && series.length === 0 ? (
        <ErrorState message="장전 예상체결 자료를 받지 못했습니다" detail={error} retry={retry} />
      ) : loading && series.length === 0 ? (
        <Skeleton label="장전 예상체결 자료를 불러오는 중입니다" rows={6} />
      ) : rangeDates.length === 0 ? (
        !connected ? (
          <FeedConnectGate message={linkUserText(link)} />
        ) : (
          <HistoryEdgeEmpty
            edge={resolveHistoryEdge({
              requestedDate: todayKst,
              availableDays,
              absence: "empty",
              today: todayKst,
            })}
          />
        )
      ) : (
        <>
          {error !== null && (
            <Notice tone="warning" className="pm-stale-notice" action={{ label: "다시 시도", onClick: retry }}>
              새 자료를 받지 못했습니다
            </Notice>
          )}
          <div className="pm-workspace" aria-busy={switchingRange}>
            <DateListPane
              rangeDates={rangeDates}
              series={series}
              focusDate={focusDate}
              isFocusToday={focusMeta.isActualToday}
              hoveredDate={hoveredDate}
              pinnedDate={pinnedDate}
              range={range}
              onHoverDate={handleHoverDate}
              onTogglePin={handleTogglePin}
              onClearPin={handleClearPin}
            />
            <OverlayChart
              series={series}
              unit={unit}
              compareSeries={compareSeries}
              comparePinned={isShowingPinned}
              onClearPin={handleClearPin}
            />
          </div>
        </>
      )}
    </div>
  );
}
