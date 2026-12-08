import { useCallback, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { useSymbolInfos } from "../../api/queries";
import { formatWonShort } from "../../lib/won";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { Badge, EmptyState, PHONE_DENSITY_HEIGHT, PHONE_VIRTUAL_OVERSCAN, Skeleton, VirtualList } from "../phone-ui";
import { useShownWhaleAvailability } from "../status/feedLoss";
import { LiveStatus } from "../ui/LiveStatus";
import { formatWhaleTime } from "../whale/whaleModel";
import type { ScatterPointInput } from "./flowModel";
import { usePhoneWhaleStream } from "./usePhoneWhaleStream";
import { useWatchlistFlowData } from "./useWatchlistFlowData";
import { WhaleProgramScatter } from "./WhaleProgramScatter";

export interface WhaleSectionProps {
  readonly live: boolean;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

const DEFAULT_MIN_BAR_WON = 300_000_000;

export function WhaleSection({ live, onOpenStock }: WhaleSectionProps) {
  const density = usePhoneShellStore((state) => state.density);
  const rowHeight = PHONE_DENSITY_HEIGHT[density];
  const stream = usePhoneWhaleStream(live);
  const watchFlow = useWatchlistFlowData({ live, leaseQuotes: true });
  const [visibleRange, setVisibleRange] = useState<{ readonly start: number; readonly end: number }>({
    start: 0,
    end: 24,
  });

  const events = stream.snapshot.events;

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

  const scatterPoints = useMemo<readonly ScatterPointInput[]>(() => {
    const points: ScatterPointInput[] = [];
    for (const code of watchFlow.symbols) {
      const summary = stream.snapshot.summaries.get(code);
      const micro = watchFlow.microBySymbol.get(code);
      const whaleNet = summary !== undefined
        ? summary.netWon / 1_000_000
        : micro?.whaleNetMillionWon;
      const programNet = micro?.programNetMillionWon;
      if (whaleNet === undefined || programNet === undefined) continue;
      const whaleTotal = summary !== undefined ? (summary.buyWon + summary.sellWon) / 1_000_000 : 0;
      const turnover = watchFlow.turnoverBySymbol.get(code) ?? whaleTotal;
      points.push({
        symbol: code,
        name: nameByCode.get(code) ?? code,
        whaleNetMillionWon: whaleNet,
        programNetMillionWon: programNet,
        turnoverMillionWon: turnover,
      });
    }
    return points;
  }, [watchFlow.symbols, watchFlow.microBySymbol, watchFlow.turnoverBySymbol, stream.snapshot.summaries, nameByCode]);

  const maxAmount = useMemo(() => {
    let max = DEFAULT_MIN_BAR_WON;
    for (const ev of events.slice(0, 60)) {
      if (ev.amountWon > max) max = ev.amountWon;
    }
    return max;
  }, [events]);

  const handleVisibleRange = useCallback((start: number, end: number) => {
    setVisibleRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  const renderRow = useCallback(
    (ev: WhaleEvent) => {
      const barPct = Math.min(100, Math.round((ev.amountWon / maxAmount) * 100));
      const sideMark = ev.side === "buy" ? "▲ 매수" : "▼ 매도";
      const displayName = nameByCode.get(ev.symbol) ?? ev.symbol;
      return (
        <button
          type="button"
          className="phone-flow-whale-row"
          data-row={String(ev.id)}
          data-symbol={ev.symbol}
          data-side={ev.side}
          onClick={() => onOpenStock(ev.symbol)}
        >
          <span className="phone-flow-whale-time num">{formatWhaleTime(ev.at)}</span>
          <span className="phone-flow-whale-name" data-symbol-name="">
            {displayName}
          </span>
          <span className="phone-flow-whale-bar-track" aria-hidden="true">
            <span
              className="phone-flow-whale-bar-fill"
              data-side={ev.side}
              style={{ width: `${barPct}%` }}
            />
          </span>
          <span className="phone-flow-whale-amt num" data-side={ev.side}>
            {sideMark} {formatWonShort(ev.amountWon)}
          </span>
        </button>
      );
    },
    [maxAmount, nameByCode, onOpenStock],
  );

  const availability = useShownWhaleAvailability(stream.snapshot.availability);
  const streamEmpty = availability === "signed_out" ? (
    <EmptyState kind="none" title="로그인하면 고래 체결을 볼 수 있습니다" />
  ) : availability === "no_source" ? (
    <EmptyState kind="none" title="고래 체결 자료가 연결되지 않았습니다" />
  ) : !stream.snapshot.initialized && live ? (
    <Skeleton shape="row" rows={5} label="고래 체결을 불러오는 중입니다" />
  ) : (
    <EmptyState kind="waiting" title="고래 체결을 기다리는 중입니다" />
  );

  return (
    <div className="phone-flow-whale" data-testid="flow-whale-section">
      <WhaleProgramScatter
        points={scatterPoints}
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
