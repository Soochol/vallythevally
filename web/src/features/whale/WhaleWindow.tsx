import { useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { formatWonShort, parseWonInput } from "../../lib/won";
import { useSymbolInfos } from "../../api/queries";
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
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import {
  DEFAULT_WHALE_MIN_WON,
  filterWhaleEvents,
  fitWhaleTableColumns,
  formatWhaleTime,
  selectWhaleRows,
  toWhaleDaySummary,
  WHALE_MIN_PRESETS,
  type WhaleDaySummary,
  type WhaleSideFilter,
  type WhaleSort,
  type WhaleTableColumns,
} from "./whaleModel";
import "./whale.css";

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
  name: string;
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
  const barPct = Math.min(100, Math.round((ev.amountWon / maxAmount) * 100));
  const netClass = summary.netWon > 0 ? "wh-up" : summary.netWon < 0 ? "wh-down" : "";
  const signedAmount = ev.side === "buy" ? ev.amountWon : -ev.amountWon;
  const stockTitle = name !== ev.symbol ? `${name} (${ev.symbol})` : ev.symbol;
  return (
    <tr
      tabIndex={0}
      data-symbol={ev.symbol}
      data-selected={selected ? "" : undefined}
      data-filtered={focused ? "" : undefined}
      {...symbolDragProps({ code: ev.symbol, name, sourceWindow: windowId })}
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
      <td title={stockTitle}>
        <div className="wh-stock">
          <span className="wh-stock-name">{name}</span>
        </div>
      </td>
      {cols.showPrice && <td className="wh-num">{formatPrice(ev.price, false)}</td>}
      <td className="wh-num wh-amt-cell">
        <div className="wh-amt-bar" data-side={ev.side} style={{ width: `${barPct}%` }} />
        <span className={`wh-amt-val ${ev.side === "buy" ? "wh-up" : "wh-down"}`}>
          {formatWonShort(signedAmount, true)}
        </span>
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
            {cols.inlineCount && (
              <span className="wh-cum-cnt">
                <span className="wh-up">{summary.buyCount}</span>/<span className="wh-down">{summary.sellCount}</span>
              </span>
            )}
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
          aria-label={focused ? `${name} 종목 필터 해제` : `${name} 종목만 모아보기`}
          title={focused ? `${name} 종목 필터 해제` : `${name} 체결만 모아보기`}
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
  const [minWon, setMinWon] = useState<number>(DEFAULT_WHALE_MIN_WON);
  const [customInput, setCustomInput] = useState("");
  const [side, setSide] = useState<WhaleSideFilter>("all");
  const [sort, setSort] = useState<WhaleSort>("latest");
  const [query, setQuery] = useState("");
  const [focusedSymbol, setFocusedSymbol] = useState<SymbolCode | null>(null);
  const [clearedAfterId, setClearedAfterId] = useState<number | null>(null);
  const [bodyWidth, setBodyWidth] = useState(600);
  const [hoveredTip, setHoveredTip] = useState<HoveredSummary | null>(null);

  useEffect(() => dropPendingOpen, []);

  useEffect(() => {
    if (clearedAfterId === null) return;
    if (snapshot.events.length === 0 || snapshot.events.every((ev) => ev.id < clearedAfterId)) {
      setClearedAfterId(null);
    }
  }, [snapshot.events, clearedAfterId]);

  const cols = useMemo(() => fitWhaleTableColumns(bodyWidth), [bodyWidth]);

  const seenCodes = useMemo(() => {
    const set = new Set<SymbolCode>();
    for (const ev of snapshot.events) set.add(ev.symbol);
    if (focusedSymbol !== null) set.add(focusedSymbol);
    return Array.from(set);
  }, [snapshot.events, focusedSymbol]);
  const symbolInfos = useSymbolInfos(seenCodes);

  const nameByCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of symbolInfos) map.set(item.code, item.name);
    return map;
  }, [symbolInfos]);

  const nameOf = useCallback((code: SymbolCode): string => nameByCode.get(code) ?? code, [nameByCode]);

  const visibleEvents = useMemo(
    () => (clearedAfterId === null ? snapshot.events : snapshot.events.filter((ev) => ev.id > clearedAfterId)),
    [snapshot.events, clearedAfterId],
  );

  const filtered = useMemo(
    () => filterWhaleEvents(visibleEvents, { minWon, side, query, focusedSymbol, nameOf }),
    [visibleEvents, minWon, side, query, focusedSymbol, nameOf],
  );

  const rows = useMemo(
    () => selectWhaleRows(filtered, sort, focusedSymbol, snapshot.summaries),
    [filtered, sort, focusedSymbol, snapshot.summaries],
  );

  const windowed = useWindowedRows(rows.length);

  useEffect(() => {
    const element = windowed.scroller.current;
    if (!element) return;
    const sync = () => {
      if (element.clientWidth > 0) setBodyWidth(element.clientWidth);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [windowed.scroller]);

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
    let maxId = clearedAfterId ?? 0;
    for (const ev of snapshot.events) {
      if (ev.id > maxId) maxId = ev.id;
    }
    if (maxId > 0) setClearedAfterId(maxId);
    setHoveredTip(null);
  };

  const applyCustomAmount = (raw: string) => {
    setCustomInput(raw);
    const parsed = parseWonInput(raw);
    if (parsed !== null) setMinWon(parsed);
  };

  const selectSymbol = useCallback((code: SymbolCode) => {
    void openResult(queryClient, code, id);
  }, [queryClient, id]);

  const toggleFocusSymbol = useCallback((code: SymbolCode) => {
    setFocusedSymbol((prev) => (prev === code ? null : code));
    setHoveredTip(null);
  }, []);

  const enterSummary = useCallback((symbol: SymbolCode, eventId: number, anchorEl: HTMLElement) => {
    setHoveredTip({ symbol, eventId, anchorEl });
  }, []);

  const leaveSummary = useCallback(() => {
    setHoveredTip(null);
  }, []);

  const handleScroll = useCallback(() => {
    windowed.onScroll();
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
    || clearedAfterId !== null;

  const resetFilters = () => {
    setSide("all");
    setQuery("");
    setFocusedSymbol(null);
    setCustomInput("");
    setMinWon(DEFAULT_WHALE_MIN_WON);
    setClearedAfterId(null);
  };

  const activePresetKey = customInput.trim() === ""
    ? (WHALE_MIN_PRESETS.find((preset) => preset.minWon === minWon)?.key ?? null)
    : null;

  const isRankMode = sort !== "latest" && focusedSymbol === null;
  const colCount = 5 + (cols.showPrice ? 1 : 0) + (cols.showCount ? 1 : 0);
  const visibleSlice = rows.slice(windowed.range.start, windowed.range.end);

  const activeTooltip = hoveredTip !== null && hoveredTip.anchorEl.isConnected
    ? {
        tip: hoveredTip,
        name: nameOf(hoveredTip.symbol),
        summary: toWhaleDaySummary(
          snapshot.summaries.get(hoveredTip.symbol),
          visibleEvents.find((ev) => ev.id === hoveredTip.eventId),
        ),
      }
    : null;

  return (
    <div className="wh-window" data-testid="whale-window">
      <div className="wh-head">
        <div className="wh-head-bar">
          <Segmented<WhaleSideFilter> label="방향" variant="boxed" size="xs" options={SIDE_OPTIONS} value={side} onChange={setSide} />
          <Segmented<WhaleSort> label="정렬" variant="boxed" size="xs" options={SORT_OPTIONS} value={sort} onChange={setSort} />
          <span className="wh-scope" data-testid="whale-watched-count">감시 {snapshot.watchedCount.toLocaleString("ko-KR")}종목</span>
          <span className="wh-spacer" />
          <button type="button" className="btn btn-sm wh-pause-btn" aria-pressed={paused} onClick={togglePause} data-testid="whale-pause">
            {paused ? "재생" : "일시정지"}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleClear} data-testid="whale-clear">비우기</button>
        </div>
      </div>

      <div className="wh-filter-bar">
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
            종목: {nameOf(focusedSymbol)} ×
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
        {!connected ? (
          <FeedConnectGate message={link?.message} />
        ) : !snapshot.initialized ? (
          <Skeleton label="고래 체결을 불러오는 중" rows={6} />
        ) : snapshot.watchedCount === 0 && snapshot.events.length === 0 ? (
          <EmptyState title="감시 중인 종목이 없습니다" />
        ) : rows.length === 0 ? (
          hasActiveFilter ? (
            <EmptyState title="조건에 맞는 체결이 없습니다" action="필터 지우기" onAction={resetFilters} />
          ) : (
            <EmptyState title="아직 고래 체결이 없습니다" />
          )
        ) : (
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
                    data-sort-active={sort === "latest" ? "" : undefined}
                    aria-sort={sort === "latest" ? "descending" : "none"}
                  >
                    <button
                      type="button"
                      className="wh-sort-btn"
                      onClick={() => setSort("latest")}
                      data-testid="whale-sort-latest"
                    >
                      시각{sort === "latest" ? "▼" : ""}
                    </button>
                  </th>
                  <th>종목</th>
                  {cols.showPrice && <th className="wh-num">체결가</th>}
                  <th className="wh-num">체결금액</th>
                  <th
                    className="wh-num"
                    data-sortable=""
                    data-sort-active={sort === "net" ? "" : undefined}
                    aria-sort={sort === "net" ? "descending" : "none"}
                  >
                    <button
                      type="button"
                      className="wh-sort-btn"
                      onClick={() => setSort("net")}
                      data-testid="whale-sort-net"
                    >
                      당일 순매수{sort === "net" ? "▼" : ""}
                    </button>
                  </th>
                  {cols.showCount && (
                    <th
                      className="wh-center"
                      data-sortable=""
                      data-sort-active={sort === "count" ? "" : undefined}
                      aria-sort={sort === "count" ? "descending" : "none"}
                    >
                      <button
                        type="button"
                        className="wh-sort-btn"
                        onClick={() => setSort("count")}
                        data-testid="whale-sort-count"
                      >
                        매/도{sort === "count" ? "▼" : ""}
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
                    key={ev.id}
                    ev={ev}
                    name={nameOf(ev.symbol)}
                    summary={toWhaleDaySummary(snapshot.summaries.get(ev.symbol), ev)}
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
        <span className="wh-foot-basis">누적: 당일 전량</span>
      </div>

      {activeTooltip !== null && (
        <Popover
          key={`${activeTooltip.tip.symbol}-${activeTooltip.tip.eventId}`}
          anchorRect={() => activeTooltip.tip.anchorEl.getBoundingClientRect()}
          placement="top"
          role="tooltip"
          focus={false}
          dismiss={false}
          restoreFocus={false}
          blockChartKeys={false}
          onClose={() => setHoveredTip(null)}
          className="ui-tooltip wh-tooltip"
          data-testid="whale-summary-tooltip"
        >
          <div className="wh-tt-head">
            <span className="wh-tt-title">
              <b>{activeTooltip.name}</b>
              {activeTooltip.name !== activeTooltip.tip.symbol && (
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
