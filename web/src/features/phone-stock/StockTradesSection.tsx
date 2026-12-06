import { useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { direction, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { marketSocket } from "../../stores/realtime";
import { resolveReplayPreviousClose } from "../book-replay/replay";
import { useBookReplayEnabled } from "../book-replay/useBookReplay";
import { useTradesReplay } from "../book-replay/useTradesReplay";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { formatQuantity } from "../market-window/format";
import { MarketStatusSlot, ReplayStatusLine } from "../market-window/MarketStatusBar";
import { tradeRows } from "../market-window/recentTrades";
import { useShownVenue } from "../market-window/useShownVenue";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { formatSecond, type TradeRow } from "../trades/tape";
import { useTradeTape } from "../trades/useTradeTape";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-flat" } as const;
const WHALE_THRESHOLD_WON = 10_000_000;
const MAX_VISIBLE_TRADES = 60;

function formatWonCompact(won: number): string {
  if (won >= 100_000_000) return `${(won / 100_000_000).toFixed(1)}억`;
  return `${Math.round(won / 10_000).toLocaleString("ko-KR")}만`;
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
  const [whaleOnly, setWhaleOnly] = useState(false);
  const minWon = whaleOnly ? WHALE_THRESHOLD_WON : 0;

  const replayEnabled = useBookReplayEnabled(code, cellId);
  const cursor = useWorkspaceReplayCursor(code, cellId);
  const tradesReplay = useTradesReplay(code, cursor, venue, minWon, cellId);
  const gated = beforeConnect !== null && tradesReplay.kind === "live";
  const liveTradesEnabled = !isIndex && liveActive && beforeConnect === null && tradesReplay.kind === "live";

  const tape = useTradeTape(marketSocket, code, venue, 1, liveTradesEnabled);
  const liveTrades = useMemo(() => tradeRows(tape.state, tape.state.historyVenue ?? venue), [tape.state, venue]);
  const replayTrades = useMemo(
    () =>
      tradesReplay.kind === "past"
        ? tradesReplay.entries.filter((entry): entry is TradeRow => entry.kind === "trade")
        : [],
    [tradesReplay],
  );
  const rows = useMemo(
    () =>
      tradesReplay.kind === "live"
        ? whaleOnly
          ? liveTrades.filter((row) => row.price * row.quantity >= WHALE_THRESHOLD_WON)
          : liveTrades
        : replayTrades,
    [tradesReplay.kind, whaleOnly, liveTrades, replayTrades],
  );

  const tradesPreviousClose =
    tradesReplay.kind === "past"
      ? resolveReplayPreviousClose(
          tradesReplay.previousClose,
          cursor.kind === "pointed" && cursor.isToday,
          previousClose,
        )
      : previousClose;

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
          rows={rows}
          previousClose={tradesPreviousClose}
          status={tradesReplay.kind === "live" ? tape.history : "ready"}
          replayReason={tradesReplay.kind === "none" ? tradesReplay.reason : null}
          isPast={tradesReplay.kind === "past"}
          whaleOnly={whaleOnly}
          onToggleWhaleOnly={() => setWhaleOnly((prev) => !prev)}
          onRetry={tape.retry}
        />
      )}

      {!gated && replayEnabled && (
        <MarketStatusSlot testId="phone-book-status-slot">
          <ReplayStatusLine view={tradesReplay} subject="체결" showVenueBadge />
        </MarketStatusSlot>
      )}
    </div>
  );
}

function StockTradesList({
  rows,
  previousClose,
  status,
  replayReason,
  isPast,
  whaleOnly,
  onToggleWhaleOnly,
  onRetry,
}: {
  readonly rows: readonly TradeRow[];
  readonly previousClose: number | null;
  readonly status: "loading" | "ready" | "failed";
  readonly replayReason: string | null;
  readonly isPast: boolean;
  readonly whaleOnly: boolean;
  readonly onToggleWhaleOnly: () => void;
  readonly onRetry: () => void;
}) {
  const body =
    replayReason !== null ? (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title={replayReason} />
      </div>
    ) : rows.length === 0 ? (
      <div className="phone-stock-section-empty">
        {status === "failed" ? (
          <ErrorState message="체결을 불러오지 못했습니다" retry={onRetry} />
        ) : status === "loading" ? (
          <Skeleton label="체결 불러오는 중" shape="row" />
        ) : (
          <EmptyState
            kind="none"
            title={
              whaleOnly
                ? "1천만 원 이상 체결이 없습니다"
                : isPast
                  ? "이 시각까지 기록된 체결이 없습니다"
                  : "체결 내역이 없습니다"
            }
          />
        )}
      </div>
    ) : (
      <>
        <div className="phone-stock-trades-head">
          <span>시각</span>
          <span className="text-right">체결가</span>
          <span className="text-right">체결량</span>
          <span className="text-right">크기</span>
        </div>
        <div className="phone-stock-trades-scroll num" data-testid="phone-book-trades">
          {rows.slice(0, MAX_VISIBLE_TRADES).map((row) => {
            const priceDir =
              previousClose !== null && previousClose > 0
                ? direction(row.price - previousClose)
                : row.side === "buy"
                  ? "up"
                  : row.side === "sell"
                    ? "down"
                    : "flat";
            const qtyClass = row.side === "buy" ? "text-up" : row.side === "sell" ? "text-down" : "text-text";
            const valueWon = row.price * row.quantity;
            const isWhale = valueWon >= WHALE_THRESHOLD_WON;
            return (
              <div key={row.key} data-trade-row="" className="phone-stock-trade-row">
                <span className="text-text-3">{formatSecond(row.secondOfDay)}</span>
                <strong className={`text-right text-m font-[600] ${DIR_CLASS[priceDir]}`}>
                  {formatPrice(row.price, false)}
                </strong>
                <span className={`text-right font-[500] ${qtyClass}`}>{formatQuantity(row.quantity)}</span>
                <span className="text-right">
                  {isWhale ? (
                    <span className="phone-stock-whale-tag">{`고래 ${formatWonCompact(valueWon)}`}</span>
                  ) : (
                    <span className="text-xs text-text-3">—</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </>
    );

  return (
    <>
      {body}
      <div className="phone-stock-trades-foot">
        <button
          type="button"
          className="phone-stock-filter-btn"
          aria-pressed={whaleOnly}
          onClick={onToggleWhaleOnly}
        >
          고래만 보기
        </button>
      </div>
    </>
  );
}
