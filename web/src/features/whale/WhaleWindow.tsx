import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleSide } from "../../api/generated/WhaleSide";
import { useSymbolInfos } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { WHALE_THRESHOLDS, isWhaleMinWon, type WhaleMinWon, whaleThresholdLabel } from "../../layout/windows/whaleThreshold";
import { WINDOW_WIDTH_STEPS } from "../../layout/windowSteps";
import { formatWonShort } from "../../lib/won";
import { listRowHeightPx } from "../../persist/density";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useUiStore, useWhaleMinWon } from "../../stores/ui";
import type { WhaleBookSnapshot } from "../../stores/whaleBook";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { EmptyState, Skeleton } from "../overlay/State";
import { dropPendingOpen, openResult } from "../screener/resultActions";
import { linkUserText } from "../status/linkText";
import { Badge } from "../ui/Badge";
import { SortHead, TableHead } from "../ui/ColHead";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { RadioMenu } from "../menu/RadioMenu";
import { ChevronIcon } from "../../ui/icons";
import { useLiveGate } from "../workspace/windowVisibility";
import { formatWhaleTime, rankWhales, type WhaleRankRow, whaleRankRow, whaleRowsInOrder, type WhaleRankSort } from "./whaleModel";
import "./whale.css";

const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);
const RANK_BAR_MIN_WIDTH_PX = 440;
const NO_RANKS: readonly WhaleRankRow[] = [];

const THRESHOLD_OPTIONS = WHALE_THRESHOLDS.map((threshold) => ({ value: String(threshold.minWon), label: `${threshold.label} 이상` }));

type WhaleTab = WhaleSide | "trades";

const TAB_OPTIONS: readonly SegmentedOption<WhaleTab>[] = [
  { value: "buy", label: "순매수" },
  { value: "sell", label: "순매도" },
  { value: "trades", label: "체결" },
];

interface HeldOrder {
  readonly view: string;
  readonly symbols: readonly SymbolCode[];
}

const signTone = (won: number): string => (won > 0 ? "wh-up" : won < 0 ? "wh-down" : "");

function useWatched(id: WindowId): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => watchedSymbol(s.layout, id, activeCell, s.groupSymbols));
}

function useWhaleSnapshot(): WhaleBookSnapshot {
  const live = useLiveGate();
  const lastLive = useRef<WhaleBookSnapshot | null>(null);
  return useSyncExternalStore(live ? subscribeWhaleBook : NOOP_SUBSCRIBE, () => {
    if (!live && lastLive.current !== null) return lastLive.current;
    lastLive.current = whaleBook.getSnapshot();
    return lastLive.current;
  });
}

interface RowProps {
  readonly symbol: SymbolCode;
  readonly name: string | undefined;
  readonly selected: boolean;
  readonly windowId: WindowId;
  readonly onSelect: (code: SymbolCode) => void;
}

function SymbolRow({ symbol, name, selected, windowId, onSelect, children }: RowProps & { children: ReactNode }) {
  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelect(symbol);
  };
  return (
    <tr
      tabIndex={0}
      data-symbol={symbol}
      data-selected={selected ? "" : undefined}
      {...symbolDragProps({ code: symbol, name: name ?? symbol, sourceWindow: windowId })}
      onClick={() => onSelect(symbol)}
      onKeyDown={onKeyDown}
    >
      {children}
    </tr>
  );
}

const RankRow = memo(function RankRow({
  rank,
  netWon,
  buyCount,
  sellCount,
  lastAt,
  barPct,
  ...row
}: RowProps & {
  rank: number;
  netWon: number;
  buyCount: number;
  sellCount: number;
  lastAt: number;
  barPct: number | null;
}) {
  return (
    <SymbolRow {...row}>
      <td className="wh-sub">{rank}</td>
      <td className="wh-name">{row.name ?? "—"}</td>
      {barPct !== null && (
        <td aria-hidden="true">
          <div className="wh-bar" data-side={netWon > 0 ? "buy" : "sell"} style={{ width: `${barPct}%` }} />
        </td>
      )}
      <td className={`wh-num wh-net ${signTone(netWon)}`} data-testid="whale-net">{formatWonShort(netWon, true)}</td>
      <td className="wh-num wh-count" data-testid="whale-count">
        <span className="wh-up">{buyCount}</span>/<span className="wh-down">{sellCount}</span>
      </td>
      <td className="wh-num wh-sub" data-testid="whale-last">{formatWhaleTime(lastAt, true)}</td>
    </SymbolRow>
  );
});

const TradeRow = memo(function TradeRow({
  at,
  side,
  amountWon,
  netWon,
  compactTime,
  ...row
}: RowProps & {
  at: number;
  side: WhaleSide;
  amountWon: number;
  netWon: number | null;
  compactTime: boolean;
}) {
  return (
    <SymbolRow {...row}>
      <td className="wh-sub">{formatWhaleTime(at, compactTime)}</td>
      <td className="wh-name">{row.name ?? "—"}</td>
      <td className={`wh-num ${side === "buy" ? "wh-up" : "wh-down"}`}>{formatWonShort(side === "buy" ? amountWon : -amountWon, true)}</td>
      <td className={`wh-num wh-net ${signTone(netWon ?? 0)}`} data-testid="whale-net">{netWon === null ? "—" : formatWonShort(netWon, true)}</td>
    </SymbolRow>
  );
});

function emptyRowsTitle(tab: WhaleTab, minWon: WhaleMinWon): string {
  if (tab === "buy") return "순매수 종목이 없습니다";
  if (tab === "sell") return "순매도 종목이 없습니다";
  return `${whaleThresholdLabel(minWon)} 이상 체결이 없습니다`;
}

function WhaleEmptyState({ snapshot, rowsTitle }: { snapshot: WhaleBookSnapshot; rowsTitle: string }) {
  const link = useFeedLink();
  const hasTrades = snapshot.events.length > 0 || snapshot.summaries.size > 0;
  if (snapshot.availability === "signed_out") {
    return (
      <EmptyState title="로그인하면 고래 체결을 볼 수 있습니다">
        <p>공용 시세 연결은 로그인 뒤 열립니다.</p>
      </EmptyState>
    );
  }
  if (snapshot.availability === "no_source") {
    return (
      <EmptyState title="고래 체결 원천이 연결되지 않았습니다">
        <p>이 시세 노드에는 수집기 공용 자료가 없습니다.</p>
      </EmptyState>
    );
  }
  if (link !== null && link.state !== "connected" && !hasTrades && snapshot.watchedCount === 0) {
    return <FeedConnectGate message={linkUserText(link)} />;
  }
  if (!snapshot.initialized) return <Skeleton label="고래 체결을 불러오는 중" rows={6} />;
  if (hasTrades) return <EmptyState title={rowsTitle} />;
  if (snapshot.availability === "ready" && snapshot.watchedCount === 0) return <EmptyState title="감시 중인 종목이 없습니다" />;
  return <EmptyState title="아직 고래 체결이 없습니다" />;
}

export function WhaleWindow({ id }: { id: WindowId }) {
  const queryClient = useQueryClient();
  const watched = useWatched(id);
  const snapshot = useWhaleSnapshot();
  const minWon = useWhaleMinWon();
  const setWhaleMinWon = useUiStore((s) => s.setWhaleMinWon);
  const [tab, setTab] = useState<WhaleTab>("buy");
  const [sort, setSort] = useState<WhaleRankSort>("net");
  const [held, setHeld] = useState<HeldOrder | null>(null);
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const thresholdRoot = useRef<HTMLSpanElement>(null);
  const loadedNames = useRef<Map<SymbolCode, string>>(new Map());

  useEffect(() => dropPendingOpen, []);

  const { events, summaries, epoch, availability } = snapshot;
  const view = `${tab}:${sort}:${minWon}:${epoch}`;
  const heldSymbols = held?.view === view ? held.symbols : null;
  const ranks = useMemo(() => {
    if (tab === "trades") return NO_RANKS;
    return heldSymbols === null ? rankWhales(summaries, minWon, tab, sort) : whaleRowsInOrder(summaries, minWon, heldSymbols);
  }, [summaries, minWon, tab, sort, heldSymbols]);
  const trades = useMemo(() => (tab === "trades" ? events.filter((ev) => ev.amountWon >= minWon) : []), [events, minWon, tab]);
  const maxNetWon = useMemo(() => ranks.reduce((max, row) => Math.max(max, Math.abs(row.netWon)), 1), [ranks]);

  const rowCount = tab === "trades" ? trades.length : ranks.length;
  const windowed = useWindowedRows(rowCount, listRowHeightPx);
  const { start, end } = windowed.range;
  const visibleRanks = ranks.slice(start, end);
  const visibleTrades = trades.slice(start, end);
  const showBar = windowed.width >= RANK_BAR_MIN_WIDTH_PX;
  const compactTime = windowed.width < WINDOW_WIDTH_STEPS.W2;

  const { scroller, onScroll } = windowed;
  const empty = rowCount === 0;
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    onScroll();
  }, [tab, sort, minWon, empty, scroller, onScroll]);

  const symbolInfos = useSymbolInfos([...new Set([...visibleRanks, ...visibleTrades].map((row) => row.symbol))]);
  const nameByCode = useMemo(() => {
    const names = new Map(loadedNames.current);
    for (const item of symbolInfos) names.set(item.code, item.name);
    return names;
  }, [symbolInfos]);
  useEffect(() => {
    loadedNames.current = nameByCode;
  }, [nameByCode]);

  const selectSymbol = useCallback((code: SymbolCode) => {
    void openResult(queryClient, code, id);
  }, [queryClient, id]);

  const rowProps = (symbol: SymbolCode): RowProps => ({
    symbol,
    name: nameByCode.get(symbol),
    selected: watched === symbol,
    windowId: id,
    onSelect: selectSymbol,
  });

  const netWonOf = (symbol: SymbolCode): number | null => {
    const summary = summaries.get(symbol);
    return summary === undefined ? null : (whaleRankRow(summary, minWon)?.netWon ?? null);
  };

  const columnCount = tab === "trades" ? 4 : showBar ? 6 : 5;
  const spacer = (height: number) => height > 0 && (
    <tr className="wh-spacer-row" aria-hidden="true">
      <td colSpan={columnCount} style={{ height }} />
    </tr>
  );

  return (
    <div className="wh-window" data-testid="whale-window">
      <WindowToolbar
        className="wh-toolbar"
        trailing={
          <span ref={thresholdRoot} className="wh-threshold-root">
            <TextButton
              className="wh-threshold"
              aria-label="고래 기준 금액"
              aria-haspopup="menu"
              expanded={thresholdOpen}
              data-testid="whale-threshold"
              onClick={() => setThresholdOpen((open) => !open)}
            >
              {whaleThresholdLabel(minWon)} 이상
              <ChevronIcon size={14} />
            </TextButton>
            {thresholdOpen && (
              <RadioMenu
                label="고래 기준"
                className="wh-threshold-menu"
                root={thresholdRoot}
                frame={{ title: "고래 기준" }}
                options={THRESHOLD_OPTIONS}
                value={String(minWon)}
                onChoose={(next) => {
                  const won = Number(next);
                  if (isWhaleMinWon(won)) setWhaleMinWon(won);
                  setThresholdOpen(false);
                }}
                onClose={() => setThresholdOpen(false)}
              />
            )}
          </span>
        }
      >
        <Segmented<WhaleTab>
          label="보기"
          variant="plain"
          size="xs"
          options={TAB_OPTIONS}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setSort("net");
          }}
        />
        {availability === "interrupted" && (
          <span className="wh-status" data-testid="whale-status-badge" role="status">
            <Badge tone="danger" size="xs" dot>수집 끊김</Badge>
          </span>
        )}
      </WindowToolbar>

      <div ref={windowed.scroller} className="wh-body" onScroll={windowed.onScroll}>
        {empty ? <WhaleEmptyState snapshot={snapshot} rowsTitle={emptyRowsTitle(tab, minWon)} /> : (
          <div ref={windowed.list}>
            <table className="wh-table" data-testid="whale-table" data-view={tab === "trades" ? "trades" : "rank"}>
              {tab === "trades" ? (
                <>
                  <colgroup>
                    <col className={compactTime ? "wh-col-time-short" : "wh-col-time"} />
                    <col />
                    <col className="wh-col-amount" />
                    <col className="wh-col-trade-net" />
                  </colgroup>
                  <TableHead>
                    <tr>
                      <th scope="col">시각</th>
                      <th scope="col">종목</th>
                      <th scope="col" className="wh-num">체결금액</th>
                      <th scope="col" className="wh-num">당일 순매수</th>
                    </tr>
                  </TableHead>
                  <tbody>
                    {spacer(windowed.spacing.paddingTop)}
                    {visibleTrades.map((ev) => (
                      <TradeRow
                        key={ev.id}
                        {...rowProps(ev.symbol)}
                        at={ev.at}
                        side={ev.side}
                        amountWon={ev.amountWon}
                        netWon={netWonOf(ev.symbol)}
                        compactTime={compactTime}
                      />
                    ))}
                    {spacer(windowed.spacing.paddingBottom)}
                  </tbody>
                </>
              ) : (
                <>
                  <colgroup>
                    <col className="wh-col-rank" />
                    <col />
                    {showBar && <col className="wh-col-bar" />}
                    <col className="wh-col-net" />
                    <col className="wh-col-count" />
                    <col className="wh-col-last" />
                  </colgroup>
                  <TableHead>
                    <tr>
                      <th scope="col" aria-label="순위">#</th>
                      <th scope="col">종목</th>
                      <SortHead className="wh-num" align="end" colSpan={showBar ? 2 : 1} direction={sort === "net" ? "descending" : null} onSort={() => setSort("net")}>
                        {tab === "buy" ? "당일 순매수" : "당일 순매도"}
                      </SortHead>
                      <SortHead className="wh-num" align="end" direction={sort === "count" ? "descending" : null} onSort={() => setSort("count")}>
                        매수/매도
                      </SortHead>
                      <th scope="col" className="wh-num">최근</th>
                    </tr>
                  </TableHead>
                  <tbody
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse") setHeld({ view, symbols: ranks.map((row) => row.symbol) });
                    }}
                    onPointerLeave={() => setHeld(null)}
                  >
                    {spacer(windowed.spacing.paddingTop)}
                    {visibleRanks.map((row, index) => (
                      <RankRow
                        key={row.symbol}
                        {...rowProps(row.symbol)}
                        rank={start + index + 1}
                        netWon={row.netWon}
                        buyCount={row.buyCount}
                        sellCount={row.sellCount}
                        lastAt={row.lastAt}
                        barPct={showBar ? Math.round((Math.abs(row.netWon) / maxNetWon) * 100) : null}
                      />
                    ))}
                    {spacer(windowed.spacing.paddingBottom)}
                  </tbody>
                </>
              )}
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
