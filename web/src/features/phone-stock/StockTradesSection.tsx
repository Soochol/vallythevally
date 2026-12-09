import { useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { direction, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { marketSocket } from "../../stores/realtime";
import { useTradeHighlightThreshold } from "../../stores/ui";
import { REPLAY_REASON, resolveReplayPreviousClose } from "../book-replay/replay";
import { useBookReplayEnabled } from "../book-replay/useBookReplay";
import { useTradesReplay } from "../book-replay/useTradesReplay";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { formatQuantity } from "../market-window/format";
import { MarketStatusSlot, ReplayStatusLine } from "../market-window/MarketStatusBar";
import { useShownVenue } from "../market-window/useShownVenue";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { DEFAULT_TRADE_HIGHLIGHT, isTradeHighlighted } from "../trades/highlight";
import { formatSecond, type TradeRow, visibleEntries } from "../trades/tape";
import { useOlderTrades } from "../trades/useOlderTrades";
import { useTradeTape } from "../trades/useTradeTape";
import { ColHead } from "../ui/ColHead";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-flat" } as const;
const MAX_VISIBLE_TRADES = 60;

function formatWonCompact(won: number): string {
  if (won >= 100_000_000) return `${(won / 100_000_000).toFixed(1)}억`;
  return `${Math.round(won / 10_000).toLocaleString("ko-KR")}만`;
}

interface TradesContentSnapshot {
  readonly code: SymbolCode;
  readonly highlightOnly: boolean;
  readonly mode: "live" | "past";
  readonly rows: readonly TradeRow[];
  readonly previousClose: number | null;
}

export interface StockTradesSectionProps {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly liveActive: boolean;
  readonly previousClose: number | null;
}

export function StockTradesSection({
  cellId,
  code,
  liveActive,
  previousClose,
}: StockTradesSectionProps) {
  const beforeConnect = useBeforeConnect();
  const venue = useShownVenue(code);
  const isIndex = isIndexCode(code);
  const highlightThreshold = useTradeHighlightThreshold();
  const filterThresholdWon = highlightThreshold ?? DEFAULT_TRADE_HIGHLIGHT.thresholdWon;
  const [highlightOnly, setHighlightOnly] = useState(false);
  const minWon = highlightOnly ? filterThresholdWon : 0;

  const replayEnabled = useBookReplayEnabled(code, cellId);
  const cursor = useWorkspaceReplayCursor(code, cellId);
  const tradesReplay = useTradesReplay(code, cursor, venue, minWon, cellId);
  const gated = beforeConnect !== null && tradesReplay.kind === "live";
  const liveTradesEnabled = !isIndex && liveActive && beforeConnect === null && tradesReplay.kind === "live";

  const tape = useTradeTape(marketSocket, code, venue, undefined, liveTradesEnabled, minWon);
  const effectiveVenue = tape.state.historyVenue ?? venue;
  const loadOlder = useOlderTrades(code, effectiveVenue, minWon, liveTradesEnabled, tape.dispatch);
  const liveView = useMemo(
    () => (tradesReplay.kind === "live" ? visibleEntries(tape.state, effectiveVenue, minWon) : null),
    [tradesReplay.kind, tape.state, effectiveVenue, minWon],
  );
  const liveTrades = useMemo(
    () =>
      liveView === null
        ? []
        : liveView.entries.filter((entry): entry is TradeRow => entry.kind === "trade"),
    [liveView],
  );
  const replayTrades = useMemo(
    () =>
      tradesReplay.kind === "past"
        ? tradesReplay.entries.filter((entry): entry is TradeRow => entry.kind === "trade")
        : [],
    [tradesReplay],
  );

  const bottom = liveView?.bottom ?? null;
  const blocked = liveView?.blocked ?? false;
  const [unblockBackfillActive, setUnblockBackfillActive] = useState(false);
  const wantsBackfill = highlightOnly || blocked || unblockBackfillActive;
  const moreKey =
    bottom?.kind === "more"
      ? `${bottom.untilSecond}:${bottom.floorWon}:${bottom.cursor ?? ""}`
      : null;
  const lastRequestedMoreKeyRef = useRef<string | null>(null);
  const lastMoreMinWonRef = useRef(minWon);
  const bottomRef = useRef(bottom);
  bottomRef.current = bottom;
  const liveRowCountRef = useRef(liveTrades.length);
  liveRowCountRef.current = liveTrades.length;

  useEffect(() => {
    setUnblockBackfillActive(false);
  }, [code, effectiveVenue, minWon]);

  useEffect(() => {
    if (
      !unblockBackfillActive
      || blocked
      || highlightOnly
      || !liveTradesEnabled
    ) {
      return;
    }
    const finished =
      liveTrades.length >= MAX_VISIBLE_TRADES
      || (bottom !== null && bottom.kind !== "more" && bottom.kind !== "loading" && bottom.kind !== "failed");
    if (finished) {
      setUnblockBackfillActive(false);
    }
  }, [unblockBackfillActive, blocked, highlightOnly, liveTradesEnabled, liveTrades.length, bottom]);

  useEffect(() => {
    if (lastMoreMinWonRef.current !== minWon) {
      lastMoreMinWonRef.current = minWon;
      lastRequestedMoreKeyRef.current = null;
    }
    if (!liveTradesEnabled || !tape.historyDone || !wantsBackfill) {
      lastRequestedMoreKeyRef.current = null;
      return;
    }
    if (moreKey === null || lastRequestedMoreKeyRef.current === moreKey) return;
    const currentBottom = bottomRef.current;
    if (currentBottom?.kind !== "more") return;
    if (liveRowCountRef.current < MAX_VISIBLE_TRADES) {
      if (blocked && !highlightOnly) {
        setUnblockBackfillActive(true);
      }
      lastRequestedMoreKeyRef.current = moreKey;
      loadOlder(currentBottom.untilSecond, currentBottom.floorWon, currentBottom.cursor);
    }
  }, [liveTradesEnabled, tape.historyDone, wantsBackfill, blocked, highlightOnly, minWon, moreKey, liveTrades.length, loadOlder]);

  const tradesPreviousClose =
    tradesReplay.kind === "past"
      ? resolveReplayPreviousClose(
          tradesReplay.previousClose,
          cursor.kind === "pointed" && cursor.isToday,
          previousClose,
        )
      : previousClose;

  const lastContentRef = useRef<TradesContentSnapshot | null>(null);
  if (
    lastContentRef.current !== null &&
    (lastContentRef.current.code !== code || lastContentRef.current.highlightOnly !== highlightOnly)
  ) {
    lastContentRef.current = null;
  }
  const currentContent: TradesContentSnapshot | null =
    tradesReplay.kind === "past"
      ? { code, highlightOnly, mode: "past", rows: replayTrades, previousClose: tradesPreviousClose }
      : tradesReplay.kind === "live"
        ? { code, highlightOnly, mode: "live", rows: liveTrades, previousClose: tradesPreviousClose }
        : null;

  const liveBackfillPending =
    tradesReplay.kind === "live"
    && tape.history === "ready"
    && bottom?.kind === "loading";
  const liveOlderFailed =
    tradesReplay.kind === "live"
    && tape.history === "ready"
    && bottom?.kind === "failed";

  if (currentContent !== null) {
    if (
      currentContent.mode === "past"
      || currentContent.rows.length > 0
      || (tape.history === "ready" && !liveBackfillPending && !liveOlderFailed)
    ) {
      lastContentRef.current = currentContent;
    }
  } else if (tradesReplay.kind === "none" && tradesReplay.reason !== REPLAY_REASON.tradesLoading) {
    lastContentRef.current = null;
  }

  const isTradesLoading = tradesReplay.kind === "none" && tradesReplay.reason === REPLAY_REASON.tradesLoading;
  const shownContent = currentContent ?? (isTradesLoading ? lastContentRef.current : null);
  const shownRows = shownContent?.rows ?? [];
  const shownPreviousClose = shownContent?.previousClose ?? tradesPreviousClose;
  const shownReplayReason =
    shownContent === null && tradesReplay.kind === "none" && !isTradesLoading ? tradesReplay.reason : null;
  const liveStatus: "loading" | "ready" | "failed" =
    tradesReplay.kind === "live"
      ? tape.history === "failed"
        ? "failed"
        : liveOlderFailed && shownRows.length === 0
          ? "failed"
          : liveBackfillPending && shownRows.length === 0
            ? "loading"
            : tape.history
      : isTradesLoading && shownContent === null
        ? "loading"
        : "ready";

  const handleRetry = () => {
    if (liveOlderFailed && bottom?.kind === "failed") {
      lastRequestedMoreKeyRef.current = null;
      loadOlder(bottom.untilSecond, bottom.floorWon, bottom.cursor);
      return;
    }
    tape.retry();
  };

  const filterDisabled =
    (shownContent === null && tradesReplay.kind === "none")
    || (tradesReplay.kind === "live" && tape.history === "failed");

  if (isIndex) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title="지수는 체결 내역을 제공하지 않습니다" />
      </div>
    );
  }

  return (
    <div
      className="phone-stock-trades-wrap"
      data-testid="phone-book-body"
      data-replay={tradesReplay.kind === "live" ? undefined : tradesReplay.kind}
    >
      {gated ? (
        <div className="phone-stock-section-empty">
          <BeforeConnectCard notice={beforeConnect} />
        </div>
      ) : (
        <StockTradesList
          rows={shownRows}
          previousClose={shownPreviousClose}
          status={liveStatus}
          replayReason={shownReplayReason}
          isPast={shownContent?.mode === "past"}
          highlightThreshold={highlightThreshold}
          filterThresholdWon={filterThresholdWon}
          highlightOnly={highlightOnly}
          filterDisabled={filterDisabled}
          onToggleHighlightOnly={() => setHighlightOnly((prev) => !prev)}
          onRetry={handleRetry}
          olderFailed={liveOlderFailed && shownRows.length > 0}
        />
      )}

      {!gated && replayEnabled && (
        <MarketStatusSlot testId="phone-book-status-slot">
          <ReplayStatusLine view={tradesReplay} subject="체결" showVenueBadge={false} />
        </MarketStatusSlot>
      )}
    </div>
  );
}

interface StockTradesListProps {
  readonly rows: readonly TradeRow[];
  readonly previousClose: number | null;
  readonly status: "loading" | "ready" | "failed";
  readonly replayReason: string | null;
  readonly isPast: boolean;
  readonly highlightThreshold: number | null;
  readonly filterThresholdWon: number;
  readonly highlightOnly: boolean;
  readonly filterDisabled: boolean;
  readonly onToggleHighlightOnly: () => void;
  readonly onRetry: () => void;
  readonly olderFailed: boolean;
}

function emptyTradesTitle(highlightOnly: boolean, filterThresholdWon: number, isPast: boolean): string {
  if (highlightOnly) return `${formatWonCompact(filterThresholdWon)}원 이상 체결이 없습니다`;
  if (isPast) return "이 시각까지 기록된 체결이 없습니다";
  return "체결 내역이 없습니다";
}

function renderTradesBody(props: StockTradesListProps) {
  if (props.replayReason !== null) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title={props.replayReason} />
      </div>
    );
  }
  if (props.rows.length === 0) {
    if (props.status === "failed") {
      return (
        <div className="phone-stock-section-empty">
          <ErrorState message="체결을 불러오지 못했습니다" retry={props.onRetry} />
        </div>
      );
    }
    if (props.status === "loading") {
      return (
        <div className="phone-stock-section-empty">
          <Skeleton label="체결 불러오는 중" shape="row" />
        </div>
      );
    }
    return (
      <div className="phone-stock-section-empty">
        <EmptyState
          kind="none"
          title={emptyTradesTitle(props.highlightOnly, props.filterThresholdWon, props.isPast)}
        />
      </div>
    );
  }

  return (
    <>
      <ColHead data-surface="phone" className="phone-stock-trades-head">
        <span>시각</span>
        <span className="text-right">체결가</span>
        <span className="text-right">체결량</span>
        <span className="text-right">크기</span>
      </ColHead>
      <div className="phone-stock-trades-scroll num" data-testid="phone-book-trades">
        {props.rows.slice(0, MAX_VISIBLE_TRADES).map((row) => {
          const priceDir =
            props.previousClose !== null && props.previousClose > 0
              ? direction(row.price - props.previousClose)
              : row.side === "buy"
                ? "up"
                : row.side === "sell"
                  ? "down"
                  : "flat";
          const qtyClass = row.side === "buy" ? "text-up" : row.side === "sell" ? "text-down" : "text-text";
          const valueWon = row.price * row.quantity;
          const highlighted = isTradeHighlighted(row, props.highlightThreshold);
          return (
            <div
              key={row.key}
              data-trade-row=""
              data-side={row.side}
              data-hl={highlighted ? "" : undefined}
              className="phone-stock-trade-row"
            >
              <span className="text-text-3">{formatSecond(row.secondOfDay)}</span>
              <strong className={`text-right text-m font-[600] ${DIR_CLASS[priceDir]}`}>
                {formatPrice(row.price, false)}
              </strong>
              <span className={`text-right font-[500] ${qtyClass}`}>{formatQuantity(row.quantity)}</span>
              <span className="text-right">
                {highlighted ? (
                  <span className="phone-stock-whale-tag">{formatWonCompact(valueWon)}</span>
                ) : (
                  <span className="text-xs text-text-3">—</span>
                )}
              </span>
            </div>
          );
        })}
        {props.olderFailed && (
          <div className="phone-stock-section-empty">
            <ErrorState message="이전 체결을 불러오지 못했습니다" retry={props.onRetry} />
          </div>
        )}
      </div>
    </>
  );
}

function StockTradesList(props: StockTradesListProps) {
  return (
    <>
      {renderTradesBody(props)}
      <div className="phone-stock-trades-foot">
        <button
          type="button"
          className="phone-stock-filter-btn"
          aria-pressed={props.highlightOnly}
          disabled={props.filterDisabled}
          onClick={props.onToggleHighlightOnly}
        >
          {`${formatWonCompact(props.filterThresholdWon)} 이상만`}
        </button>
      </div>
    </>
  );
}
