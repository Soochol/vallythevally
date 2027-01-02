import { useCallback, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { useSymbolInfos } from "../../api/queries";
import { formatPrice, formatSignedNumber } from "../../lib/format";
import { Select } from "../menu/Select";
import {
  Badge,
  EmptyState,
  PHONE_DENSITY_HEIGHT,
  PHONE_VIRTUAL_OVERSCAN,
  Segmented,
  type SegmentedOption,
  Skeleton,
  VirtualList,
} from "../phone-ui";
import { LiveStatus } from "../ui/LiveStatus";
import { formatWhaleTime } from "../whale/whaleModel";
import {
  filterWhaleEvents,
  WHALE_AMOUNT_OPTIONS,
  WHALE_BIG_TRADE_WON,
  type WhaleAmountPreset,
  type WhaleProgramPairInput,
  type WhaleScope,
} from "./flowModel";
import { usePhoneWhaleStream } from "./usePhoneWhaleStream";
import { useWatchlistFlowData } from "./useWatchlistFlowData";
import { useWatchlistUnread, WATCHLIST_UNREAD_TITLE } from "../watch/WatchlistUnread";
import { WhaleProgramGroups } from "./WhaleProgramGroups";

export interface WhaleSectionProps {
  readonly live: boolean;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

const SCOPE_OPTIONS: readonly SegmentedOption<WhaleScope>[] = [
  { value: "mine", label: "내 종목" },
  { value: "all", label: "전체" },
];

export function WhaleSection({ live, onOpenStock }: WhaleSectionProps) {
  const rowHeight = PHONE_DENSITY_HEIGHT.compact;
  const stream = usePhoneWhaleStream(live);
  const watchFlow = useWatchlistFlowData({ live, leaseQuotes: false });
  const unread = useWatchlistUnread();
  const [userScope, setUserScope] = useState<WhaleScope | null>(null);
  const [minAmountWon, setMinAmountWon] = useState<WhaleAmountPreset>(0);
  const [visibleRange, setVisibleRange] = useState<{ readonly start: number; readonly end: number }>({
    start: 0,
    end: 24,
  });

  const scope: WhaleScope = userScope ?? (watchFlow.symbols.length > 0 ? "mine" : "all");
  const watchlistSet = useMemo(() => new Set<SymbolCode>(watchFlow.symbols), [watchFlow.symbols]);

  const allEvents = stream.snapshot.events;
  const events = useMemo(
    () => filterWhaleEvents(allEvents, scope, watchlistSet, minAmountWon),
    [allEvents, scope, watchlistSet, minAmountWon],
  );
  const hasAllMatchingAmount = useMemo(
    () =>
      scope === "mine" &&
      filterWhaleEvents(allEvents, "all", watchlistSet, minAmountWon).length > 0,
    [allEvents, scope, watchlistSet, minAmountWon],
  );

  const requestedCodes = useMemo(() => {
    const set = new Set<SymbolCode>(watchFlow.symbols);
    const sliceEnd = Math.min(events.length, visibleRange.end + PHONE_VIRTUAL_OVERSCAN);
    const sliceStart = Math.max(0, visibleRange.start - PHONE_VIRTUAL_OVERSCAN);
    for (let i = sliceStart; i < sliceEnd; i += 1) {
      const ev = events[i];
      if (ev) set.add(ev.symbol);
    }
    return [...set];
  }, [watchFlow.symbols, events, visibleRange.start, visibleRange.end]);

  const symbolInfos = useSymbolInfos(requestedCodes);
  const nameByCode = useMemo(() => {
    const map = new Map<SymbolCode, string>();
    for (const info of symbolInfos) map.set(info.code, info.name);
    return map;
  }, [symbolInfos]);

  const pairItems = useMemo<readonly WhaleProgramPairInput[]>(() => {
    const items: WhaleProgramPairInput[] = [];
    for (const code of watchFlow.symbols) {
      const summary = stream.snapshot.summaries.get(code);
      const micro = watchFlow.microBySymbol.get(code);
      const whaleNet = summary !== undefined ? summary.netWon / 1_000_000 : micro?.whaleNetMillionWon;
      const programNet = micro?.programNetMillionWon;
      if (whaleNet === undefined || programNet === undefined) continue;
      items.push({
        symbol: code,
        name: nameByCode.get(code) ?? code,
        whaleNetMillionWon: whaleNet,
        programNetMillionWon: programNet,
      });
    }
    return items;
  }, [watchFlow.symbols, watchFlow.microBySymbol, stream.snapshot.summaries, nameByCode]);

  const handleVisibleRange = useCallback((start: number, end: number) => {
    setVisibleRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  const renderRow = useCallback(
    (ev: WhaleEvent) => {
      const isBig = ev.amountWon >= WHALE_BIG_TRADE_WON;
      const sideLabel = ev.side === "buy" ? "매수" : "매도";
      const displayName = nameByCode.get(ev.symbol) ?? ev.symbol;
      return (
        <button
          type="button"
          className="phone-flow-whale-row"
          data-row={String(ev.id)}
          data-symbol={ev.symbol}
          data-side={ev.side}
          data-big={isBig ? "true" : undefined}
          onClick={() => onOpenStock(ev.symbol)}
        >
          <span className="phone-flow-whale-name" data-symbol-name="">
            {displayName}
          </span>
          <span className="phone-flow-whale-time num">{formatWhaleTime(ev.at)}</span>
          <span className="phone-flow-whale-price num">{formatPrice(ev.price, false)}</span>
          <span className="phone-flow-whale-amt num" data-side={ev.side}>
            <span className="sr-only">{sideLabel} </span>
            {formatSignedNumber((ev.side === "buy" ? 1 : -1) * (ev.amountWon / 100_000_000), 1)}
          </span>
        </button>
      );
    },
    [nameByCode, onOpenStock],
  );

  const availability = stream.snapshot.availability;
  const hasAnyEvents = allEvents.length > 0;
  const streamEmpty =
    availability === "signed_out" ? (
      <EmptyState kind="none" title="로그인하면 고래 체결을 볼 수 있습니다" />
    ) : availability === "no_source" ? (
      <EmptyState kind="none" title="고래 체결 자료가 연결되지 않았습니다" />
    ) : !stream.snapshot.initialized && live ? (
      <Skeleton shape="row" rows={5} label="고래 체결을 불러오는 중입니다" />
    ) : hasAllMatchingAmount ? (
      <EmptyState kind={unread ? "failed" : "none"} title={unread ? WATCHLIST_UNREAD_TITLE : "내 종목의 고래 체결이 없습니다"}>
        <button
          type="button"
          className="btn phone-flow-all-btn"
          data-testid="flow-whale-show-all"
          onClick={() => setUserScope("all")}
        >
          전체 보기
        </button>
      </EmptyState>
    ) : hasAnyEvents && minAmountWon > 0 ? (
      <EmptyState kind="none" title="선택한 금액 이상의 고래 체결이 없습니다">
        <button
          type="button"
          className="btn phone-flow-all-btn"
          data-testid="flow-whale-reset-amount"
          onClick={() => setMinAmountWon(0)}
        >
          전체 금액 보기
        </button>
      </EmptyState>
    ) : (
      <EmptyState kind="waiting" title="고래 체결을 기다리는 중입니다" />
    );

  return (
    <div className="phone-flow-whale" data-testid="flow-whale-section">
      <WhaleProgramGroups
        items={pairItems}
        hasWatchlist={watchFlow.symbols.length > 0}
        onSelectSymbol={onOpenStock}
      />

      <div
        className="phone-flow-stream-wrap"
        data-stream-paused={stream.frozen ? "true" : "false"}
        data-stream-pressing={stream.pressing ? "true" : "false"}
      >
        <div className="phone-flow-stream-head">
          <h2 className="phone-flow-heading">
            <span>고래 체결</span>
            <span className="phone-flow-sub">실시간</span>
          </h2>
          <div className="phone-flow-stream-controls">
            {stream.frozen && (
              <span data-testid="flow-whale-paused-badge">
                <Badge tone="warning" size="xs">
                  {stream.heldCount > 0 ? `멈춤 · +${stream.heldCount}건` : "멈춤"}
                </Badge>
              </span>
            )}
            {availability === "interrupted" && (
              <Badge tone="danger" size="xs">
                실시간 아님
              </Badge>
            )}
            <LiveStatus
              fetchedAt={stream.fetchedAt}
              live={live && !stream.frozen && availability === "ready"}
              loading={live && !stream.snapshot.initialized}
              stopped={stream.manualPaused}
              statusTestId="flow-whale-live-status"
              onToggle={stream.toggleManualPause}
            />
          </div>
        </div>

        <div className="phone-flow-stream-filters">
          <Segmented<WhaleScope>
            label="고래 체결 대상"
            size="sm"
            options={SCOPE_OPTIONS}
            value={scope}
            onChange={setUserScope}
          />
          <Select<WhaleAmountPreset>
            label="최소 체결 금액"
            value={minAmountWon}
            options={WHALE_AMOUNT_OPTIONS}
            onChange={setMinAmountWon}
            showTriggerIcon={false}
            className="phone-flow-filter-select"
          />
        </div>

        {events.length > 0 && (
          <div className="phone-flow-whale-columns" aria-hidden="true">
            <span>종목</span>
            <span>시각</span>
            <span>가격</span>
            <span>금액 억</span>
          </div>
        )}

        <div
          className="phone-flow-list-host"
          data-testid="flow-whale-list-host"
          onPointerDown={stream.onPressStart}
        >
          <VirtualList
            items={events}
            rowHeight={rowHeight}
            overscan={PHONE_VIRTUAL_OVERSCAN}
            getKey={(ev) => String(ev.id)}
            renderRow={renderRow}
            onVisibleRangeChange={handleVisibleRange}
            ariaLabel="고래 체결 목록"
            role="list"
            empty={streamEmpty}
            className="phone-flow-vlist"
          />
        </div>
      </div>
    </div>
  );
}
