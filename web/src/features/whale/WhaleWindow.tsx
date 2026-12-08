import { useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { useSymbolInfos, useSymbolSearch } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { formatWonShort, parseWonInput } from "../../lib/won";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { Popover } from "../overlay/Popover";
import { EmptyState, Skeleton } from "../overlay/State";
import { dropPendingOpen, openResult } from "../screener/resultActions";
import { useShownWhaleAvailability } from "../status/feedLoss";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import {
  buildWhaleDaySummaries,
  createWhaleClearCutoff,
  DEFAULT_WHALE_MIN_WON,
  filterWhaleEvents,
  fitWhaleTableColumns,
  formatWhaleTime,
  isWhaleEventAfterCutoff,
  selectWhaleRows,
  toWhaleDaySummary,
  WHALE_MIN_PRESETS,
  type WhaleClearCutoff,
  type WhaleDaySummary,
  type WhaleSideFilter,
  type WhaleSort,
  type WhaleTableColumns,
} from "./whaleModel";
import "./whale.css";
import { linkUserText } from "../status/linkText";

const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);

const SIDE_OPTIONS: readonly SegmentedOption<WhaleSideFilter>[] = [
  { value: "all", label: "전체" },
  { value: "buy", label: "매수", tone: "up" },
  { value: "sell", label: "매도", tone: "down" },
];

const SORT_OPTIONS: readonly SegmentedOption<WhaleSort>[] = [
  { value: "latest", label: "최신" },
  { value: "net", label: "순매수" },
  { value: "count", label: "횟수" },
  { value: "total", label: "총대금" },
];

const SORT_BANNER_LABEL: Readonly<Record<Exclude<WhaleSort, "latest">, string>> = {
  net: "당일 순매수순",
  count: "당일 횟수순",
  total: "당일 총대금순",
};

const PRESET_OPTIONS: readonly SegmentedOption<string>[] = WHALE_MIN_PRESETS.map((preset) => ({
  value: preset.key,
  label: preset.label,
}));

interface HoveredSummary {
  readonly symbol: SymbolCode;
  readonly eventId: number;
  readonly anchorEl: HTMLElement;
}

const WhaleTableRow = memo(function WhaleTableRow({
  ev,
  name,
  summary,
  maxAmount,
  cols,
  selected,
  focused,
  windowId,
  onSelect,
  onToggleFocus,
  onEnterSummary,
  onLeaveSummary,
}: {
  ev: WhaleEvent;
  name: string | undefined;
  summary: WhaleDaySummary;
  maxAmount: number;
  cols: WhaleTableColumns;
  selected: boolean;
  focused: boolean;
  windowId: WindowId;
  onSelect: (code: SymbolCode) => void;
  onToggleFocus: (code: SymbolCode) => void;
  onEnterSummary: (symbol: SymbolCode, eventId: number, anchorEl: HTMLElement) => void;
  onLeaveSummary: () => void;
}) {
  const hasFill = ev.quantity > 0 && ev.amountWon > 0;
  const barPct = hasFill ? Math.min(100, Math.round((ev.amountWon / maxAmount) * 100)) : 0;
  const netClass = summary.netWon > 0 ? "wh-up" : summary.netWon < 0 ? "wh-down" : "";
  const signedAmount = ev.side === "buy" ? ev.amountWon : -ev.amountWon;
  const displayName = name ?? "—";
  const actionName = name ?? "선택 종목";
  return (
    <tr
      tabIndex={0}
      data-symbol={ev.symbol}
      data-selected={selected ? "" : undefined}
      data-filtered={focused ? "" : undefined}
      {...symbolDragProps({ code: ev.symbol, name: name ?? ev.symbol, sourceWindow: windowId })}
      onClick={() => onSelect(ev.symbol)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(ev.symbol);
        }
      }}
    >
      <td className="wh-time">{formatWhaleTime(ev.at, cols.compactTime)}</td>
      <td title={name ?? undefined}>
        <div className="wh-stock">
          <span className={name ? "wh-stock-name" : "wh-stock-name wh-stock-fallback"}>{displayName}</span>
        </div>
      </td>
      {cols.showPrice && <td className="wh-num">{formatPrice(ev.price, false)}</td>}
      <td className="wh-num wh-amt-cell">
        {hasFill ? (
          <>
            <div className="wh-amt-bar" data-side={ev.side} style={{ width: `${barPct}%` }} />
            <span className={`wh-amt-val ${ev.side === "buy" ? "wh-up" : "wh-down"}`}>
              {formatWonShort(signedAmount, true)}
            </span>
          </>
        ) : (
          <span className="wh-amt-empty">—</span>
        )}
      </td>
      <td
        className="wh-num wh-cum-td"
        data-testid="whale-cum-cell"
        onMouseEnter={(e) => onEnterSummary(ev.symbol, ev.id, e.currentTarget)}
        onMouseLeave={onLeaveSummary}
      >
        <div className="wh-cum-cell">
          <div className="wh-cum-top">
            <span className={`wh-cum-net ${netClass}`}>{formatWonShort(summary.netWon, true)}</span>
          </div>
          <div className="wh-ratio-track" aria-hidden="true">
            <span className="wh-ratio-buy" style={{ width: `${summary.buyPct}%` }} />
            <span className="wh-ratio-sell" style={{ width: `${100 - summary.buyPct}%` }} />
          </div>
        </div>
      </td>
      {cols.showCount && (
        <td
          className="wh-center"
          onMouseEnter={(e) => onEnterSummary(ev.symbol, ev.id, e.currentTarget)}
          onMouseLeave={onLeaveSummary}
        >
          <span className="wh-up">{summary.buyCount}</span>/<span className="wh-down">{summary.sellCount}</span>
        </td>
      )}
      <td className="wh-center wh-pin-td">
        <button
          type="button"
          className="wh-pin-btn"
          data-testid="whale-pin-btn"
          data-active={focused ? "" : undefined}
          aria-pressed={focused}
          aria-label={focused ? `${actionName} 종목 필터 해제` : `${actionName} 종목만 모아보기`}
          title={focused ? `${actionName} 종목 필터 해제` : `${actionName} 체결만 모아보기`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFocus(ev.symbol);
          }}
        >
          ⌕
        </button>
      </td>
    </tr>
  );
});

function renderWhaleEmptyState({
  availability,
  initialized,
  watchedCount,
  eventsLength,
  summariesSize,
  rowsLength,
  hasActiveFilter,
  connected,
  hasWhaleData,
  linkMessage,
  onResetFilters,
}: {
  availability: ReturnType<typeof whaleBook.getSnapshot>["availability"];
  initialized: boolean;
  watchedCount: number;
  eventsLength: number;
  summariesSize: number;
  rowsLength: number;
  hasActiveFilter: boolean;
  connected: boolean;
  hasWhaleData: boolean;
  linkMessage: string | null | undefined;
  onResetFilters: () => void;
}) {
  if (availability === "signed_out") {
    return (
      <EmptyState title="로그인하면 고래 체결을 볼 수 있습니다">
        <p>공용 시세 연결은 로그인 뒤 열립니다.</p>
      </EmptyState>
    );
  }
  if (availability === "no_source") {
    return (
      <EmptyState title="고래 체결 원천이 연결되지 않았습니다">
        <p>이 시세 노드에는 수집기 공용 자료가 없습니다.</p>
      </EmptyState>
    );
  }
  if (!connected && !hasWhaleData) {
    return <FeedConnectGate message={linkMessage} />;
  }
  if (!initialized) {
    return <Skeleton label="고래 체결을 불러오는 중" rows={6} />;
  }
  if (availability === "ready" && watchedCount === 0 && eventsLength === 0 && summariesSize === 0) {
    return <EmptyState title="감시 중인 종목이 없습니다" />;
  }
  if (rowsLength === 0) {
    return hasActiveFilter
      ? <EmptyState title="조건에 맞는 체결이 없습니다" action="필터 지우기" onAction={onResetFilters} />
      : <EmptyState title="아직 고래 체결이 없습니다" />;
  }
  return null;
}

function useWatched(id: WindowId): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => watchedSymbol(s.layout, id, activeCell, s.groupSymbols));
}

export function WhaleWindow({ id }: { id: WindowId }) {
  const queryClient = useQueryClient();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const watched = useWatched(id);
  const [paused, setPaused] = useState(false);
  const [frozenSnapshot, setFrozenSnapshot] = useState(() => whaleBook.getSnapshot());
  const snapshot = useSyncExternalStore(
    paused ? NOOP_SUBSCRIBE : subscribeWhaleBook,
    () => (paused ? frozenSnapshot : whaleBook.getSnapshot()),
  );
  const availability = useShownWhaleAvailability(snapshot.availability);
  const [presetMinWon, setPresetMinWon] = useState<number>(DEFAULT_WHALE_MIN_WON);
  const [minWon, setMinWon] = useState<number>(DEFAULT_WHALE_MIN_WON);
  const [customInput, setCustomInput] = useState("");
  const [side, setSide] = useState<WhaleSideFilter>("all");
  const [sort, setSort] = useState<WhaleSort>("latest");
  const [query, setQuery] = useState("");
  const [focusedSymbol, setFocusedSymbol] = useState<SymbolCode | null>(null);
  const [clearedCutoff, setClearedCutoff] = useState<WhaleClearCutoff | null>(null);
  const [hoveredTip, setHoveredTip] = useState<HoveredSummary | null>(null);
  const hoveredAnchorRef = useRef<HTMLElement | null>(null);
  const loadedNamesRef = useRef<Map<SymbolCode, string>>(new Map());

  useEffect(() => dropPendingOpen, []);

  useEffect(() => {
    if (clearedCutoff === null) return;
    if (snapshot.events.length === 0 && snapshot.summaries.size === 0) {
      setClearedCutoff(null);
    }
  }, [snapshot.events.length, snapshot.summaries.size, clearedCutoff]);

  const trimmedQuery = query.trim();
  const searchResult = useSymbolSearch(trimmedQuery);
  const matchedQueryCodes = useMemo(() => {
    const data = searchResult?.data;
    if (!trimmedQuery || !data || data.q !== trimmedQuery || data.rows.length === 0) return undefined;
    const set = new Set<SymbolCode>();
    for (const item of data.rows) set.add(item.code);
    return set;
  }, [trimmedQuery, searchResult?.data]);

  const visibleEvents = useMemo(
    () => (clearedCutoff === null
      ? snapshot.events
      : snapshot.events.filter((ev) => isWhaleEventAfterCutoff(ev, snapshot.epoch, clearedCutoff))),
    [snapshot.events, snapshot.epoch, clearedCutoff],
  );

  const summaryBySymbol = useMemo(
    () => buildWhaleDaySummaries(snapshot.summaries, visibleEvents),
    [snapshot.summaries, visibleEvents],
  );

  const cachedNameOf = useCallback((code: SymbolCode): string => loadedNamesRef.current.get(code) ?? "", []);

  const filtered = useMemo(
    () => filterWhaleEvents(visibleEvents, { minWon, side, query, focusedSymbol, nameOf: cachedNameOf, matchedQueryCodes }),
    [visibleEvents, minWon, side, query, focusedSymbol, cachedNameOf, matchedQueryCodes],
  );

  const rows = useMemo(
    () => selectWhaleRows(filtered, sort, focusedSymbol, snapshot.summaries, {
      minWon,
      side,
      query,
      nameOf: cachedNameOf,
      matchedQueryCodes,
      clearedAfterAt: clearedCutoff?.at ?? null,
      summaryBySymbol,
    }),
    [filtered, sort, focusedSymbol, snapshot.summaries, minWon, side, query, cachedNameOf, matchedQueryCodes, clearedCutoff, summaryBySymbol],
  );

  const windowed = useWindowedRows(rows.length);

  const widthTier = windowed.width < 360 ? 0 : windowed.width < 420 ? 1 : windowed.width < 480 ? 2 : 3;
  const cols = useMemo(() => {
    const sampleWidth = widthTier === 0 ? 340 : widthTier === 1 ? 380 : widthTier === 2 ? 440 : 520;
    return fitWhaleTableColumns(sampleWidth);
  }, [widthTier]);

  const rowsEmpty = rows.length === 0;
  useLayoutEffect(() => {
    const scroller = windowed.scroller.current;
    if (!scroller) return;
    if (scroller.scrollTop !== 0) scroller.scrollTop = 0;
    windowed.onScroll();
  }, [sort, side, minWon, query, focusedSymbol, clearedCutoff, rowsEmpty, windowed.scroller, windowed.onScroll]);

  const visibleSlice = rows.slice(windowed.range.start, windowed.range.end);

  const requestedCodes = useMemo(() => {
    const set = new Set<SymbolCode>();
    for (const ev of visibleSlice) set.add(ev.symbol);
    if (focusedSymbol !== null) set.add(focusedSymbol);
    if (hoveredTip !== null) set.add(hoveredTip.symbol);
    return Array.from(set);
  }, [visibleSlice, focusedSymbol, hoveredTip]);
  const symbolInfos = useSymbolInfos(requestedCodes);

  const nameByCode = useMemo(() => {
    const map = new Map<SymbolCode, string>(loadedNamesRef.current);
    for (const item of symbolInfos) map.set(item.code, item.name);
    const searchRows = searchResult?.data?.rows;
    if (searchRows) {
      for (const item of searchRows) map.set(item.code, item.name);
    }
    return map;
  }, [symbolInfos, searchResult?.data?.rows]);

  useEffect(() => {
    for (const item of symbolInfos) loadedNamesRef.current.set(item.code, item.name);
    const searchRows = searchResult?.data?.rows;
    if (searchRows) {
      for (const item of searchRows) loadedNamesRef.current.set(item.code, item.name);
    }
  }, [symbolInfos, searchResult?.data?.rows]);

  const totals = useMemo(() => {
    let buyWon = 0;
    let sellWon = 0;
    for (const ev of filtered) {
      if (ev.side === "buy") buyWon += ev.amountWon;
      else sellWon += ev.amountWon;
    }
    return { buyWon, sellWon, netWon: buyWon - sellWon };
  }, [filtered]);

  const togglePause = () => {
    if (!paused) setFrozenSnapshot(whaleBook.getSnapshot());
    setPaused((p) => !p);
  };

  const handleClear = () => {
    const nextCutoff = createWhaleClearCutoff(snapshot.events, snapshot.summaries, snapshot.epoch);
    if (nextCutoff !== null) setClearedCutoff(nextCutoff);
    hoveredAnchorRef.current = null;
    setHoveredTip(null);
  };

  const applyCustomAmount = (raw: string) => {
    setCustomInput(raw);
    if (raw.trim() === "") {
      setMinWon(presetMinWon);
      return;
    }
    const parsed = parseWonInput(raw);
    if (parsed !== null) setMinWon(parsed);
  };

  const selectSymbol = useCallback((code: SymbolCode) => {
    void openResult(queryClient, code, id);
  }, [queryClient, id]);

  const toggleFocusSymbol = useCallback((code: SymbolCode) => {
    setFocusedSymbol((prev) => (prev === code ? null : code));
    hoveredAnchorRef.current = null;
    setHoveredTip(null);
  }, []);

  const enterSummary = useCallback((symbol: SymbolCode, eventId: number, anchorEl: HTMLElement) => {
    hoveredAnchorRef.current = anchorEl;
    setHoveredTip({ symbol, eventId, anchorEl });
  }, []);

  const leaveSummary = useCallback(() => {
    hoveredAnchorRef.current = null;
    setHoveredTip(null);
  }, []);

  const handleScroll = useCallback(() => {
    windowed.onScroll();
    hoveredAnchorRef.current = null;
    setHoveredTip(null);
  }, [windowed]);

  const maxAmount = useMemo(() => {
    let max = 300_000_000;
    for (let i = 0; i < Math.min(rows.length, 60); i++) {
      if (rows[i]!.amountWon > max) max = rows[i]!.amountWon;
    }
    return max;
  }, [rows]);

  const hasActiveFilter =
    side !== "all"
    || query.trim() !== ""
    || focusedSymbol !== null
    || minWon !== DEFAULT_WHALE_MIN_WON
    || customInput.trim() !== ""
    || clearedCutoff !== null;

  const resetFilters = () => {
    setSide("all");
    setQuery("");
    setFocusedSymbol(null);
    setCustomInput("");
    setPresetMinWon(DEFAULT_WHALE_MIN_WON);
    setMinWon(DEFAULT_WHALE_MIN_WON);
    setClearedCutoff(null);
  };

  const activePresetKey = customInput.trim() === ""
    ? (WHALE_MIN_PRESETS.find((preset) => preset.minWon === minWon)?.key ?? null)
    : null;

  const isRankMode = sort !== "latest" && focusedSymbol === null;
  const effectiveSort: WhaleSort = focusedSymbol !== null ? "latest" : sort;
  const colCount = 5 + (cols.showPrice ? 1 : 0) + (cols.showCount ? 1 : 0);
  const hasWhaleData = snapshot.events.length > 0 || snapshot.summaries.size > 0 || snapshot.watchedCount > 0;

  const activeTooltip = hoveredTip !== null && hoveredTip.anchorEl.isConnected
    ? {
        tip: hoveredTip,
        name: nameByCode.get(hoveredTip.symbol),
        summary: summaryBySymbol.get(hoveredTip.symbol) ?? toWhaleDaySummary(
          snapshot.summaries.get(hoveredTip.symbol),
          visibleEvents.find((ev) => ev.id === hoveredTip.eventId),
        ),
      }
    : null;

  const emptyBody = renderWhaleEmptyState({
    availability,
    initialized: snapshot.initialized,
    watchedCount: snapshot.watchedCount,
    eventsLength: snapshot.events.length,
    summariesSize: snapshot.summaries.size,
    rowsLength: rows.length,
    hasActiveFilter,
    connected,
    hasWhaleData,
    linkMessage: linkUserText(link),
    onResetFilters: resetFilters,
  });

  return (
    <div className="wh-window" data-testid="whale-window">
      <div className="wh-head">
        <div className="wh-head-bar">
          <Segmented<WhaleSideFilter> label="방향" variant="boxed" size="xs" options={SIDE_OPTIONS} value={side} onChange={setSide} />
          {(availability === "ready" || availability === "interrupted") && (
            <span className="wh-scope" data-testid="whale-watched-count">감시 {snapshot.watchedCount.toLocaleString("ko-KR")}종목</span>
          )}
          {availability === "interrupted" && (
            <span className="wh-status-badge" data-testid="whale-status-badge" role="status">
              <Badge tone="danger" size="xs" dot>수집 끊김</Badge>
            </span>
          )}
          <span className="wh-spacer" />
          <button type="button" className="btn btn-sm wh-pause-btn" aria-pressed={paused} onClick={togglePause} data-testid="whale-pause">
            {paused ? "재생" : "일시정지"}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleClear} data-testid="whale-clear">비우기</button>
        </div>
      </div>

      <div className="wh-filter-bar">
        <Segmented<WhaleSort> label="정렬" variant="boxed" size="xs" options={SORT_OPTIONS} value={sort} onChange={setSort} />
        <Segmented
          label="최소 금액"
          variant="boxed"
          size="xs"
          options={PRESET_OPTIONS}
          value={activePresetKey}
          onChange={(key) => {
            const preset = WHALE_MIN_PRESETS.find((item) => item.key === key);
            if (!preset) return;
            setCustomInput("");
            setPresetMinWon(preset.minWon);
            setMinWon(preset.minWon);
          }}
        />
        <input
          type="text"
          className="ui-field wh-custom-input"
          value={customInput}
          onChange={(e) => applyCustomAmount(e.target.value)}
          placeholder="직접(예:2억)"
          aria-label="사용자 정의 최소 금액"
          data-testid="whale-custom-min"
        />
        <input
          type="text"
          className="ui-field wh-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="종목·코드 검색"
          aria-label="종목 검색"
          data-testid="whale-search"
        />
        {focusedSymbol !== null && (
          <Chip
            size="xs"
            tone="accent"
            pressed
            onPressedChange={() => setFocusedSymbol(null)}
            data-testid="whale-focus-chip"
            className="wh-focus-chip"
          >
            종목: {nameByCode.get(focusedSymbol) ?? "선택 종목"} ×
          </Chip>
        )}
      </div>

      {isRankMode && rows.length > 0 && (
        <div className="wh-sort-banner" data-testid="whale-sort-banner">
          <span>
            <b>{SORT_BANNER_LABEL[sort]}</b> · 종목별 최신 대표 체결 ({rows.length}종목)
          </span>
          <button type="button" className="wh-banner-btn" onClick={() => setSort("latest")}>
            최신순 복귀
          </button>
        </div>
      )}

      <div ref={windowed.scroller} className="wh-body" onScroll={handleScroll}>
        {emptyBody ?? (
          <div ref={windowed.list}>
            <table className="wh-table" data-testid="whale-stream-table">
              <colgroup>
                <col style={{ width: `${cols.timeWidth}px` }} />
                <col />
                {cols.showPrice && <col style={{ width: `${cols.priceWidth}px` }} />}
                <col style={{ width: `${cols.amountWidth}px` }} />
                <col style={{ width: `${cols.netWidth}px` }} />
                {cols.showCount && <col style={{ width: `${cols.countWidth}px` }} />}
                <col style={{ width: `${cols.pinWidth}px` }} />
              </colgroup>
              <thead>
                <tr>
                  <th
                    data-sortable=""
                    data-sort-active={effectiveSort === "latest" ? "" : undefined}
                    aria-sort={effectiveSort === "latest" ? "descending" : "none"}
                  >
                    <button
                      type="button"
                      className="wh-sort-btn"
                      onClick={() => setSort("latest")}
                      data-testid="whale-sort-latest"
                    >
                      시각{effectiveSort === "latest" ? "▼" : ""}
                    </button>
                  </th>
                  <th>종목</th>
                  {cols.showPrice && <th className="wh-num">체결가</th>}
                  <th
                    className="wh-num"
                    data-sortable=""
                    data-sort-active={effectiveSort === "total" ? "" : undefined}
                    aria-sort={effectiveSort === "total" ? "descending" : "none"}
                  >
                    <button
                      type="button"
                      className="wh-sort-btn"
                      onClick={() => setSort("total")}
                      data-testid="whale-sort-total"
                      title="당일 총대금순 정렬"
                    >
                      체결금액{effectiveSort === "total" ? "▼" : ""}
                    </button>
                  </th>
                  <th
                    className="wh-num"
                    data-sortable=""
                    data-sort-active={effectiveSort === "net" ? "" : undefined}
                    aria-sort={effectiveSort === "net" ? "descending" : "none"}
                  >
                    <button
                      type="button"
                      className="wh-sort-btn"
                      onClick={() => setSort("net")}
                      data-testid="whale-sort-net"
                    >
                      당일 순매수{effectiveSort === "net" ? "▼" : ""}
                    </button>
                  </th>
                  {cols.showCount && (
                    <th
                      className="wh-center"
                      data-sortable=""
                      data-sort-active={effectiveSort === "count" ? "" : undefined}
                      aria-sort={effectiveSort === "count" ? "descending" : "none"}
                    >
                      <button
                        type="button"
                        className="wh-sort-btn"
                        onClick={() => setSort("count")}
                        data-testid="whale-sort-count"
                      >
                        매/도{effectiveSort === "count" ? "▼" : ""}
                      </button>
                    </th>
                  )}
                  <th className="wh-center" aria-label="종목 필터" />
                </tr>
              </thead>
              <tbody>
                {windowed.spacing.paddingTop > 0 && (
                  <tr className="wh-spacer-row" aria-hidden="true">
                    <td colSpan={colCount} style={{ height: windowed.spacing.paddingTop }} />
                  </tr>
                )}
                {visibleSlice.map((ev) => (
                  <WhaleTableRow
                    key={isRankMode ? ev.symbol : ev.id}
                    ev={ev}
                    name={nameByCode.get(ev.symbol)}
                    summary={summaryBySymbol.get(ev.symbol) ?? toWhaleDaySummary(snapshot.summaries.get(ev.symbol), ev)}
                    maxAmount={maxAmount}
                    cols={cols}
                    selected={watched === ev.symbol}
                    focused={focusedSymbol === ev.symbol}
                    windowId={id}
                    onSelect={selectSymbol}
                    onToggleFocus={toggleFocusSymbol}
                    onEnterSummary={enterSummary}
                    onLeaveSummary={leaveSummary}
                  />
                ))}
                {windowed.spacing.paddingBottom > 0 && (
                  <tr className="wh-spacer-row" aria-hidden="true">
                    <td colSpan={colCount} style={{ height: windowed.spacing.paddingBottom }} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="wh-foot">
        <span data-testid="whale-stat-count">{filtered.length}건</span>
        <span>매수 <b className="wh-up">{formatWonShort(totals.buyWon)}</b></span>
        <span>매도 <b className="wh-down">{formatWonShort(totals.sellWon)}</b></span>
        <span>순매수 <b className={totals.netWon > 0 ? "wh-up" : totals.netWon < 0 ? "wh-down" : ""}>{formatWonShort(totals.netWon, true)}</b></span>
        <span className="wh-foot-basis">표시 합계 · 누적 열 당일 전량</span>
      </div>

      {activeTooltip !== null && (
        <Popover
          key={`${activeTooltip.tip.symbol}-${activeTooltip.tip.eventId}`}
          anchor={hoveredAnchorRef}
          anchorRect={() => activeTooltip.tip.anchorEl.getBoundingClientRect()}
          placement="top"
          follow
          role="tooltip"
          focus={false}
          dismiss={false}
          restoreFocus={false}
          blockChartKeys={false}
          onClose={() => {
            hoveredAnchorRef.current = null;
            setHoveredTip(null);
          }}
          className="ui-tooltip wh-tooltip"
          data-testid="whale-summary-tooltip"
        >
          <div className="wh-tt-head">
            <span className="wh-tt-title">
              <b>{activeTooltip.name ?? "종목명 미확인"}</b>
              {activeTooltip.name && (
                <span className="wh-tt-code">{activeTooltip.tip.symbol}</span>
              )}
            </span>
            <span className="wh-tt-basis">당일 전량 (1천만+)</span>
          </div>
          <div className="wh-tt-row">
            <span>총 매수</span>
            <span className="wh-up wh-tt-val">
              {formatWonShort(activeTooltip.summary.buyWon)} ({activeTooltip.summary.buyCount}회)
            </span>
          </div>
          <div className="wh-tt-row">
            <span>총 매도</span>
            <span className="wh-down wh-tt-val">
              {formatWonShort(activeTooltip.summary.sellWon)} ({activeTooltip.summary.sellCount}회)
            </span>
          </div>
          <div className="wh-tt-row">
            <span>당일 순매수</span>
            <span
              className={`wh-tt-val ${
                activeTooltip.summary.netWon > 0 ? "wh-up" : activeTooltip.summary.netWon < 0 ? "wh-down" : ""
              }`}
            >
              {formatWonShort(activeTooltip.summary.netWon, true)}
            </span>
          </div>
          <div className="wh-tt-row">
            <span>총 거래대금 · 횟수</span>
            <span className="wh-tt-val">
              {formatWonShort(activeTooltip.summary.totalWon)} · {activeTooltip.summary.totalCount}회
            </span>
          </div>
          <div className="wh-tt-bar" aria-hidden="true">
            <span className="wh-ratio-buy" style={{ width: `${activeTooltip.summary.buyPct}%` }} />
            <span className="wh-ratio-sell" style={{ width: `${100 - activeTooltip.summary.buyPct}%` }} />
          </div>
          <div className="wh-tt-foot">
            매수 비중 {activeTooltip.summary.buyPct}% · 최근 체결가 {formatPrice(activeTooltip.summary.lastPrice, false)}원
          </div>
        </Popover>
      )}
    </div>
  );
}
