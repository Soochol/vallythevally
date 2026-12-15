import { useEffect, useLayoutEffect, useRef, useState, type UIEvent } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../../layout/kinds";
import { formatDecimal } from "../../lib/format";
import { BUSY_WINDOW_PER_SECOND, countRecent } from "../../lib/motion";
import { tapeRowHeightPx } from "../../persist/density";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { marketSocket } from "../../stores/realtime";
import { useTradeSoundWatch } from "../../stores/tradeSound";
import { useTradeHighlightThreshold, useTradesMinWon, useUiStore, useVenue, useDensity } from "../../stores/ui";
import { REPLAY_REASON, resolveReplayPreviousClose } from "../book-replay/replay";
import { useTradesReplay } from "../book-replay/useTradesReplay";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { HISTORY_EDGE_TITLE } from "../../lib/historyEdge";
import { formatThresholdWon, presetOf } from "../../layout/windows/tradeHighlight";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { MarketSymbolName, useDayQuote } from "../market-window/MarketHead";
import { resolveFeedStatus } from "../market-window/feedStatus";
import { MarketFeedStatusBar } from "../market-window/MarketStatusBar";
import { RelayLimitNotice } from "../relay-limits/RelayLimitNotice";
import { Notice } from "../ui/Notice";
import { RatioBar } from "../market-window/parts";
import { formatQuantity } from "../market-window/format";
import { scrollAction } from "../market-window/recentTrades";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { EmptyState } from "../overlay/State";
import { useWindowVisible } from "../workspace/windowVisibility";
import { ColHead } from "../ui/ColHead";
import { TradeRow } from "./TradeRow";
import { TradesSettingsPopover } from "./TradesSettingsPopover";
import type { MinAmountFocusRequest } from "./MinAmountField";
import { cumulativeDayVolume, formatSecond, LOAD_AHEAD_ROWS, pendingTradeCount, recentBuySell, syncDayVolumeAnchor, visibleEntries, type DayVolumeAnchor, type TapeEntry } from "../../feed/tradeTape";
import { useOlderTrades } from "./useOlderTrades";
import { useTradeTape } from "./useTradeTape";
import "./trades.css";

const BUSY_SCAN_ROWS = 32;

function isBusy(entries: readonly TapeEntry[]): boolean {
  const recent = entries.slice(0, BUSY_SCAN_ROWS).map((entry) => (entry.kind === "trade" && entry.origin === "live" ? entry.receivedAt : 0));
  return countRecent(recent, Date.now()) > BUSY_WINDOW_PER_SECOND;
}

export function TradesWindow({ id }: { id: WindowId }) {
  const venue = useVenue();
  return <MarketWindowGate id={id}>{(code) => <TradesBody key={`${code}:${venue}`} id={id} code={code} venue={venue} />}</MarketWindowGate>;
}

interface TradesContentSnapshot {
  readonly mode: "live" | "past";
  readonly entries: readonly TapeEntry[];
  readonly strength: number | null;
  readonly cumulative: number | null;
  readonly previousClose: number | null;
  readonly integratedOnly: boolean;
}

function TradesBody({ id, code, venue }: { id: WindowId; code: SymbolCode; venue: Venue }) {
  const windowVisible = useWindowVisible();
  const density = useDensity();
  const highlightThreshold = useTradeHighlightThreshold();
  const replayEnabled = useBookReplayEnabled(code, id);
  const cursor = useWorkspaceReplayCursor(code, id);
  const isLive = cursor.kind === "live";
  useTradeSoundWatch(code, windowVisible && isLive);
  const minWon = useTradesMinWon();
  const setMinWon = useUiStore((s) => s.setTradesMinWon);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filterFocus, setFilterFocus] = useState<MinAmountFocusRequest | null>(null);
  const { state, dispatch, history, historyDone, rejected, connected, downSince, downReason, retry } = useTradeTape(marketSocket, code, venue, undefined, windowVisible && isLive, minWon);
  const feedClosed = useSymbolRegularClosed(code);
  const effectiveVenue = state.historyVenue ?? venue;
  const quote = useDayQuote(code, effectiveVenue, windowVisible);
  const [dayVolumeAnchor, setDayVolumeAnchor] = useState<DayVolumeAnchor | null>(null);
  const activeDayAnchor = syncDayVolumeAnchor(dayVolumeAnchor, effectiveVenue, quote.volume, quote.updatedAt, state.liveTotals);
  if (activeDayAnchor !== dayVolumeAnchor) setDayVolumeAnchor(activeDayAnchor);
  const replay = useTradesReplay(code, cursor, venue, minWon, id);
  const previousClose =
    replay.kind === "past"
      ? resolveReplayPreviousClose(replay.previousClose, cursor.kind === "pointed" && cursor.isToday, quote.previousClose)
      : quote.previousClose;

  const heldRef = useRef(false);
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  useEffect(() => {
    if (!isLive || !windowVisible) heldRef.current = false;
  }, [isLive, windowVisible]);
  useEffect(() => () => {
    if (heldRef.current) dispatchRef.current({ type: "release" });
  }, []);

  const loadOlder = useOlderTrades(code, effectiveVenue, minWon, windowVisible && isLive, dispatch);
  const liveView = isLive ? visibleEntries(state, effectiveVenue, minWon) : null;
  const lastContentRef = useRef<TradesContentSnapshot | null>(null);
  const currentContent: TradesContentSnapshot | null =
    replay.kind === "past"
      ? {
          mode: "past",
          entries: replay.entries,
          strength: replay.strength,
          cumulative: replay.cumVolume,
          previousClose,
          integratedOnly: replay.venue === "combined" && venue !== "combined",
        }
      : replay.kind === "live"
        ? {
            mode: "live",
            entries: liveView!.entries,
            strength: state.strength,
            cumulative: cumulativeDayVolume(state, effectiveVenue, quote.volume, activeDayAnchor?.liveTotals),
            previousClose,
            integratedOnly: state.historyVenue === "combined" && venue !== "combined",
          }
        : null;

  if (currentContent !== null) {
    if (currentContent.mode === "past" || currentContent.entries.length > 0) {
      lastContentRef.current = currentContent;
    }
  } else if (replay.kind === "none" && replay.reason !== REPLAY_REASON.tradesLoading) {
    lastContentRef.current = null;
  }

  const shownContent =
    currentContent ?? (replay.kind === "none" && replay.reason === REPLAY_REASON.tradesLoading ? lastContentRef.current : null);

  const entries = shownContent?.entries ?? [];
  const bottom = liveView?.bottom ?? null;
  const blocked = liveView?.blocked ?? false;
  const pendingCount = isLive ? pendingTradeCount(state, effectiveVenue, minWon) : 0;
  const strength = shownContent?.strength ?? null;
  const cumulative = shownContent?.cumulative ?? null;
  const shownPreviousClose = shownContent?.previousClose ?? previousClose;
  const integratedOnly = shownContent?.integratedOnly ?? false;
  const split = recentBuySell(entries);
  const windowed = useWindowedRows(entries.length);
  const empty = entries.length === 0;

  const bottomRef = useRef(bottom);
  bottomRef.current = bottom;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const entriesLengthRef = useRef(entries.length);
  entriesLengthRef.current = entries.length;
  const moreKey =
    bottom?.kind === "more"
      ? `${bottom.untilSecond}:${bottom.floorWon}:${bottom.cursor ?? ""}`
      : null;
  const lastRequestedMoreKeyRef = useRef<string | null>(null);
  const lastMoreMinWonRef = useRef(minWon);

  useEffect(() => {
    if (lastMoreMinWonRef.current !== minWon) {
      lastMoreMinWonRef.current = minWon;
      lastRequestedMoreKeyRef.current = null;
    }
    if (!isLive || !windowVisible || !historyDone) {
      lastRequestedMoreKeyRef.current = null;
      return;
    }
    if (moreKey === null || lastRequestedMoreKeyRef.current === moreKey) return;
    const currentBottom = bottomRef.current;
    if (currentBottom?.kind !== "more") return;
    if (entriesLengthRef.current === 0 || windowed.range.end >= entriesLengthRef.current - LOAD_AHEAD_ROWS) {
      lastRequestedMoreKeyRef.current = moreKey;
      loadOlder(currentBottom.untilSecond, currentBottom.floorWon, currentBottom.cursor);
    }
  }, [isLive, windowVisible, historyDone, minWon, moreKey, windowed.range.end, entries.length, loadOlder]);

  const prevClampMinWonRef = useRef(minWon);
  useLayoutEffect(() => {
    const previousMinWon = prevClampMinWonRef.current;
    if (previousMinWon === minWon) return;
    prevClampMinWonRef.current = minWon;
    if (!isLive || !windowVisible || !historyDone) return;
    const element = windowed.scroller.current;
    if (minWon < previousMinWon && element) {
      const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
      if (element.scrollTop > maxScrollTop) {
        element.scrollTop = maxScrollTop;
        windowed.onScroll();
        if (scrollAction(element.scrollTop) === "release" && heldRef.current) {
          heldRef.current = false;
          dispatch({ type: "release" });
        }
      }
    }
  }, [minWon, isLive, windowVisible, historyDone, windowed.scroller, windowed.onScroll, dispatch]);

  const prevRefillMinWonRef = useRef(minWon);
  useEffect(() => {
    if (!isLive || !windowVisible || !historyDone) return;
    const previousMinWon = prevRefillMinWonRef.current;
    if (previousMinWon === minWon) return;
    prevRefillMinWonRef.current = minWon;
    const currentBottom = bottomRef.current;
    if (currentBottom?.kind !== "more") return;
    const element = windowed.scroller.current;
    const rowHeight = tapeRowHeightPx(density);
    const viewportRows = Math.ceil((element?.clientHeight || 480) / rowHeight);
    if (blockedRef.current || entriesLengthRef.current < 2 * viewportRows) {
      lastRequestedMoreKeyRef.current = `${currentBottom.untilSecond}:${currentBottom.floorWon}:${currentBottom.cursor ?? ""}`;
      loadOlder(currentBottom.untilSecond, currentBottom.floorWon, currentBottom.cursor);
    }
  }, [minWon, isLive, windowVisible, historyDone, density, windowed.scroller, loadOlder]);

  const onTapeScroll = (event: UIEvent<HTMLDivElement>) => {
    windowed.onScroll();
    if (!isLive || !windowVisible) return;
    const action = scrollAction(event.currentTarget.scrollTop);
    if ((action === "hold") !== heldRef.current) {
      heldRef.current = action === "hold";
      dispatch({ type: action });
    }
  };
  const jumpToNewest = () => {
    const element = windowed.scroller.current;
    if (element) element.scrollTop = 0;
    windowed.onScroll();
    heldRef.current = false;
    dispatch({ type: "release" });
  };

  return (
    <div className="tr-window" data-testid="trades-window" data-symbol={code} data-replay={replay.kind === "live" ? undefined : replay.kind}>
      <div className="mw-head tr-strips">
        <MarketSymbolName windowId={id} code={code} />
        <span className="mw-head-div" aria-hidden="true" />
        <div className="tr-strip-metrics">
          {strength !== null && (
            <span className="tr-figure" data-figure="strength" title="체결강도">
              <span className="tr-name">강도</span>
              <b data-testid="trade-strength" data-dir={strength >= 100 ? "up" : "down"}>{`${formatDecimal(strength)}%`}</b>
            </span>
          )}
          <RatioBar buy={split.buy} sell={split.sell} label="최근 체결의 매수·매도 비율" />
          <span className="tr-figure" data-figure="cumulative" title="누적">
            <span className="tr-name">누적</span>
            <b data-testid="trade-cumulative">{cumulative === null ? "—" : formatQuantity(cumulative)}</b>
          </span>
        </div>
        <div className="tr-strip-controls">
          {integratedOnly && <span className="mw-integrated" data-testid="trade-integrated-only" title="이 종목은 선택한 거래소로 조회되지 않아 통합 값을 보입니다"><span>통합</span><span className="tr-detail"> 기준</span></span>}
          <TradesSettingsPopover
            open={settingsOpen}
            focusOnOpen={filterFocus}
            onOpenChange={(next) => {
              setSettingsOpen(next);
              if (!next) setFilterFocus(null);
            }}
            leading={
              minWon > 0 ? (
                <span className="tr-filter-chip" data-testid="trade-filter-chip">
                  <button
                    type="button"
                    className="tr-filter-chip-btn"
                    title={`최소 체결 금액 ${formatThresholdWon(minWon)} 원 이상 · 모든 체결창 · 눌러서 바꾸기`}
                      onClick={() => {
                        setFilterFocus((previous) => ({
                          target: presetOf(minWon) === "custom" ? "input" : "preset",
                          seq: (previous?.seq ?? 0) + 1,
                        }));
                        setSettingsOpen(true);
                      }}
                  >
                    {formatThresholdWon(minWon)}↑
                  </button>
                  <button
                    type="button"
                    className="tr-filter-chip-clear"
                    aria-label="필터 끄기"
                    title="필터 끄기"
                    onClick={() => setMinWon(0)}
                  >
                    ✕
                  </button>
                </span>
              ) : null
            }
          />
        </div>
      </div>
      <RelayLimitNotice code={code} />
      {isLive && history === "failed" && <Notice tone="danger" className="mw-notice" action={{ label: "다시 시도", onClick: retry }}>당일 체결을 불러오지 못했습니다</Notice>}
      <div className="tr-body" data-testid="trade-body">
        {shownContent === null && replay.kind === "none" ? (
          replay.edge !== undefined ? <HistoryEdgeEmpty edge={replay.edge} /> : <EmptyState title={replay.reason} />
        ) : (
          <>
            {isLive && pendingCount > 0 && (
              <button type="button" className="tr-new-pill" data-testid="trade-new-pill" onClick={jumpToNewest}>
                새 체결 {formatQuantity(pendingCount)}건 ▲
              </button>
            )}
            <div ref={windowed.scroller} className="tr-tape" data-testid="trade-tape" data-held={isLive && state.holding ? "" : undefined} role="table" aria-label="체결 내역" onScroll={onTapeScroll}>
              <ColHead role="row" className="tr-head">
                <span role="columnheader">시각</span>
                <span role="columnheader">체결가</span>
                <span role="columnheader">체결량</span>
              </ColHead>
              <div ref={windowed.list} className="tr-rows" style={windowed.spacing} data-busy={isBusy(entries) ? "" : undefined}>
                {entries.slice(windowed.range.start, windowed.range.end).map((entry) =>
                  entry.kind === "gap" ? (
                    <div key={entry.key} role="row" className="tr-gap" data-testid="trade-gap" data-cause={entry.cause}>
                      끊김 {formatSecond(entry.fromSecond)}{entry.toSecond === null ? " · 이어지기를 기다립니다" : ` → 이어짐 ${formatSecond(entry.toSecond)}`}
                    </div>
                  ) : (
                    <TradeRow key={entry.key} row={entry} previousClose={shownPreviousClose} thresholdWon={highlightThreshold} />
                  ),
                )}
              </div>
              {isLive && historyDone && bottom !== null && bottom.kind !== "idle" && bottom.kind !== "more" && (
                <div className="tr-older" data-testid="trade-older" data-state={bottom.kind}>
                  {bottom.kind === "loading" && (
                    <>
                      <span className="tr-older-spin" aria-hidden="true" />
                      <span>이전 체결 불러오는 중</span>
                    </>
                  )}
                  {bottom.kind === "failed" && (
                    <>
                      <span>이전 체결을 불러오지 못했습니다</span>
                      <button type="button" className="tr-older-retry" onClick={() => loadOlder(bottom.untilSecond, bottom.floorWon, bottom.cursor)}>
                        다시 시도
                      </button>
                    </>
                  )}
                  {bottom.kind === "start-of-day" && <span>09:00:00 장 시작까지 모두 봤습니다</span>}
                  {bottom.kind === "capped" && <span>최근 5,000건까지 이어 봅니다 · 더 이전은 호가 복기</span>}
                  {bottom.kind === "unavailable" && (
                    <span>
                      {bottom.reason === "symbol_not_collected"
                        ? HISTORY_EDGE_TITLE.noSymbolData
                        : HISTORY_EDGE_TITLE.missingDay}
                    </span>
                  )}
                </div>
              )}
              {empty && (shownContent?.mode === "past" || history !== "failed") && (
                <div className="tr-empty">
                  <p>
                    {shownContent?.mode === "past"
                      ? minWon === 0
                        ? "이 시각까지 기록된 체결이 없습니다"
                        : `${formatThresholdWon(minWon)} 원 이상 체결이 이 시각까지 없습니다`
                      : history === "loading"
                        ? "당일 체결을 불러오는 중입니다"
                        : minWon === 0
                          ? "체결이 아직 없습니다"
                          : `${formatThresholdWon(minWon)} 원 이상 체결이 아직 없습니다`}
                  </p>
                  {minWon > 0 && history !== "loading" && (
                    <button type="button" className="ts-link tr-empty-reset" onClick={() => setMinWon(0)}>
                      필터 끄기
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
      <MarketFeedStatusBar
        testId="trades-status-slot"
        feed={resolveFeedStatus({ connected, rejected, downSince, downReason }, feedClosed)}
        subject="체결"
        replay={replay}
        replayEnabled={replayEnabled}
        feedClosed={feedClosed}
      />
    </div>
  );
}
