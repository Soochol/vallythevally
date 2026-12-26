import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePreMarketCompare, usePreMarketDays } from "../../api/premarket";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { useFeedLink } from "../../stores/kiwoomLink";
import { serverNow, useServerClock } from "../../api/serverClock";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { resolveHistoryEdge } from "../../lib/historyEdge";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { FeedConnectGate, UnlinkedEmptyState, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { HelpIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { PopoverFrame, PopRow } from "../overlay/PopoverFrame";
import { Figure, TextButton, WindowToolbar } from "../ui/WindowRows";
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

type RangeValue = "5" | "10";

const RANGE_OPTIONS: readonly SegmentOption<RangeValue>[] = [
  { value: "5", label: "5일", testId: "premarket-range-5" },
  { value: "10", label: "2주", testId: "premarket-range-10" },
];

const UNIT_OPTIONS: readonly SegmentOption<VolumeUnit>[] = [
  { value: "qty", label: "수량", testId: "premarket-unit-qty" },
  { value: "turnover", label: "금액", testId: "premarket-unit-turnover" },
];

interface HelpRow {
  readonly text: string;
  readonly swatch: "pm-swatch-band" | "pm-swatch-line";
  readonly tier?: "outer" | "inner";
  readonly kind?: "price" | "vol" | "compare";
  readonly state?: "above" | "inside" | "below";
}

const HELP_ROWS: readonly HelpRow[] = [
  { text: "과거 최저-최고", swatch: "pm-swatch-band", tier: "outer" },
  { text: "과거 25-75%", swatch: "pm-swatch-band", tier: "inner" },
  { text: "과거 최고를 넘은 예상가", swatch: "pm-swatch-line", kind: "price", state: "above" },
  { text: "과거 최고를 넘은 예상물량", swatch: "pm-swatch-line", kind: "vol", state: "above" },
  { text: "과거 범위 안", swatch: "pm-swatch-line", kind: "price", state: "inside" },
  { text: "과거 최저보다 낮음", swatch: "pm-swatch-line", kind: "price", state: "below" },
  { text: "견주는 날짜", swatch: "pm-swatch-line", kind: "compare" },
];

interface SymbolDateState {
  readonly symbol: SymbolCode;
  readonly date: string;
}

export function PreMarketWindow({ id }: { id: WindowId }) {
  const collapsed = useSymbolRowCollapsed(id);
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

  const headControls =
    stockSymbol !== null && rangeDates.length > 0 ? (
      <>
        <Segmented
          label="비교 기간"
          options={RANGE_OPTIONS}
          value={String(range) as RangeValue}
          onChange={(next) => setRange(next === "5" ? 5 : 10)}
        />
        <Segmented label="물량 단위" options={UNIT_OPTIONS} value={unit} onChange={(next: VolumeUnit) => setUnit(next)} />
        <TextButton
          ref={helpBtnRef}
          className="pm-help-btn"
          data-testid="premarket-help-btn"
          aria-label="범위 밴드 설명"
          title="범위 밴드 읽는 법"
          expanded={helpOpen}
          onClick={() => setHelpOpen((prev) => !prev)}
        >
          <HelpIcon size={14} />
        </TextButton>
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
            <PopoverFrame head={{ title: "범위 밴드 읽는 법", aside: focusMeta.helpTitle }}>
              {HELP_ROWS.map((row) => (
                <PopRow
                  key={row.text}
                  label={
                    <span className="pm-help-label">
                      <span className={row.swatch} data-tier={row.tier} data-kind={row.kind} data-state={row.state} aria-hidden="true" />
                      <span>{row.text}</span>
                    </span>
                  }
                />
              ))}
            </PopoverFrame>
          </Popover>
        )}
      </>
    ) : null;

  const hasHeadMetrics = Boolean((focusSeries && lastFocusPt) || isFocusPending);
  const showHead = !collapsed || hasHeadMetrics || headControls !== null;

  return (
    <div
      className="pm"
      data-testid="premarket-window"
      data-symbol={stockSymbol ?? ""}
    >
      {showHead && (
        <WindowToolbar className="pm-head" trailing={<WindowHeadOr windowId={id} slot="inline">{headControls}</WindowHeadOr>}>
          {!collapsed && (
            <InlineSymbolInput
              windowId={id}
              code={stockSymbol}
              name={symbolInfo.data?.name ?? null}
              placeholder="종목 미선택"
              className="pm-sym-name"
              testId="premarket-symbol-name"
            />
          )}

          {focusSeries && lastFocusPt ? (
          <div className="pm-head-metrics" data-testid="premarket-head-metrics">
            {!focusMeta.isActualToday && focusMeta.shortDate !== "" && (
              <span className="win-tag" data-testid="premarket-focus-date">
                {focusMeta.shortDate}
              </span>
            )}
            <Figure label="예상가" className="pm-head-price">
              <span className="pm-head-won">{formatWon(lastFocusPt.expectedPriceWon)}원</span>{" "}
              <span className="pm-val" data-tone={valueTone(lastFocusPt.expectedReturnPct)}>
                {formatSignedPct(lastFocusPt.expectedReturnPct)}
              </span>
            </Figure>
            <Figure label="예상물량" className="pm-head-vol">
              {formatVolumeValue(pointVolumeValue(lastFocusPt, unit), unit)}
            </Figure>
            {isFocusLive && (
              <span className="win-tag pm-live-tag" data-testid="premarket-live-badge">
                <span className="pm-live-dot" aria-hidden="true" />
                <span>{formatSecOfDay(lastFocusPt.secOfDay, false)}</span>
              </span>
            )}
          </div>
        ) : isFocusPending ? (
          <div className="pm-head-metrics" data-testid="premarket-head-metrics">
            <span className="win-tag pm-live-tag" data-testid="premarket-pending-badge">
              <span className="pm-live-dot" aria-hidden="true" />
              <span>08:50 대기</span>
            </span>
          </div>
        ) : null}
        </WindowToolbar>
      )}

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
