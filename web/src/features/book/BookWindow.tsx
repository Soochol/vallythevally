import { type ComponentProps, useCallback, useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TickRule } from "../../lib/tick";
import type { WindowId } from "../../layout/kinds";
import { useLadderDensity, useOrderSettings, useTradeHighlightThreshold, useUiStore } from "../../stores/ui";
import { useLayoutStore } from "../../stores/layout";
import { publishPricePick, useHasMatchingNormalOrder } from "../../stores/pricePick";
import { useCallAuctionSession } from "../../stores/callAuctionSession";
import { useTradeSoundWatch } from "../../stores/tradeSound";
import { useViSession } from "../../stores/viSession";
import { buildDefaultLadder, type LadderRow, ROWS_ABOVE_BASE, withVisibleRepeats } from "../market-window/ladder";
import { infoSlot, replayInfoSlot, replayTradeSlot, tradeSlot } from "../market-window/LadderSlots";
import { MarketHead } from "../market-window/MarketHead";
import { useShownRejection } from "../market-window/feedStatus";
import { BookStatusBar } from "../market-window/MarketStatusBar";
import { RelayLimitNotice } from "../relay-limits/RelayLimitNotice";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { LadderFooter, TotalFigure } from "../market-window/parts";
import { PriceLadder } from "../market-window/PriceLadder";
import { placeInfoItems, replayInfoItems } from "../market-window/quoteInfo";
import { isReplayGap, ReplayGapEmpty, ReplayHeadTime, type ReplayHeadTimeView, replayHeadTimeOf } from "../market-window/ReplayHead";
import { SymbolHead } from "../market-window/SymbolHead";
import { type InfoPager, useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { ExpectedDockedPanel, ExpectedMiniPanelAnchor } from "../expected-history/ExpectedPanelView";
import { useExpectedPanel } from "../expected-history/useExpectedPanel";
import type { EndedSessionSnapshot } from "../expected-history/useExpectedSessionLatch";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { ladderRowHeightPx } from "../../layout/windows/orderSettings";
import { ExpectedEndedChip, ExpectedEndedHeaderBar, ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { ColHead } from "../ui/ColHead";
import { useWindowReplayActions } from "../book-replay/useWindowReplayActions";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { useOrderWindowAccount } from "../order/useOrderAccount";
import { useFillAccount } from "../replay-fills/useFillAccount";
import { useLadderFills, useReplayMoment } from "../replay-fills/useLadderFills";
import { useOtherLinkTickReplay } from "../tick-replay/scope";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { WindowHeadSlot } from "../workspace/windowHeadSlot";
import { useWindowVisible } from "../workspace/windowVisibility";
import { BookSettingsPopover } from "./BookSettingsPopover";
import { useRowsPerSide, visibleLadderRows } from "./useRowsPerSide";

const EMPTY_ROWS: readonly LadderRow[] = [];

type PastPriceLadderProps = Omit<ComponentProps<typeof PriceLadder>, "fills"> & { id: WindowId; code: SymbolCode; tickRule: TickRule };

function PastPriceLadder({ id, code, tickRule, ...ladder }: PastPriceLadderProps) {
  const moment = useReplayMoment(useWorkspaceReplayCursor(code, id));
  const account = useFillAccount(useOrderWindowAccount().current);
  const fills = useLadderFills(code, moment, account, tickRule);
  return <PriceLadder {...ladder} fills={fills} />;
}

function BookBody({ id, code, pager }: { id: WindowId; code: SymbolCode; pager: InfoPager }) {
  const collapsed = useSymbolRowCollapsed(id);
  const windowVisible = useWindowVisible();
  const ladderBox = useRef<HTMLDivElement>(null);
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const highlightThreshold = useTradeHighlightThreshold();
  const { divider, skipSpreadGap, rate } = settings;
  const resolvedLadderDensity = useLadderDensity();
  const rowHeightPx = ladderRowHeightPx(resolvedLadderDensity);
  const market = useLadderMarket(code, pager, skipSpreadGap, id);
  const otherLinkTickReplay = useOtherLinkTickReplay(id, code);
  const windowLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const hasMatchingNormalOrder = useHasMatchingNormalOrder(id, code);
  const handlePriceClick = useCallback((price: number) => {
    publishPricePick({ symbol: code, link: windowLink, price, sourceKind: "book" });
  }, [code, windowLink]);
  const { feed, replay, footer, view, liveView, trades } = market;
  const replayActions = useWindowReplayActions(code, id);
  const headTime = replayHeadTimeOf(replay);
  const rowsPerSide = useRowsPerSide(ladderBox, rowHeightPx);
  useTradeSoundWatch(code, windowVisible && replay.kind === "live");
  const shownLadder = replay.kind === "past" || (replay.kind === "live" && liveView !== null && market.liveQuotes !== null);
  const viState = useViSession(code, market.venueVi, market.expected, replay.kind === "live", shownLadder, market.liveView?.t ?? null);
  const auctionState = useCallAuctionSession(code, market.venue, market.symbolInfo?.nxtEnabled === true, market.expected, replay.kind === "live" && shownLadder && viState.kind === "inactive", market.liveView?.t ?? null);
  const expectedBarActive = viState.kind === "active" || auctionState.kind === "active";
  const liveRows = useMemo<readonly LadderRow[]>(() => {
    if (replay.kind !== "live" || liveView === null || market.liveQuotes === null) return EMPTY_ROWS;
    const fullRows = buildDefaultLadder({ ...market.liveQuotes, bounds: market.bounds, skipSpreadGap, tickRule: market.tickRule });
    return rowsPerSide >= ROWS_ABOVE_BASE ? fullRows : withVisibleRepeats(visibleLadderRows(fullRows, rowsPerSide), feed.lastPrice);
  }, [replay.kind, liveView, market.liveQuotes, market.bounds, skipSpreadGap, market.tickRule, rowsPerSide, feed.lastPrice]);
  const expectedPanel = useExpectedPanel({
    windowId: id,
    scopeKey: `${code}:${market.venue}`,
    viState,
    auctionState,
    containerRef: ladderBox,
    rows: liveRows,
    rowHeightPx,
    enabled: view !== null && replay.kind === "live",
    lastPrice: replay.kind === "live" ? feed.lastPrice : null,
    lastPriceAt: replay.kind === "live" ? feed.lastPriceAt : null,
    previousClose: market.headPreviousClose,
  });
  const settingsPopover = useMemo(
    () => <BookSettingsPopover settings={settings} onChange={setSettings} />,
    [settings, setSettings],
  );
  const rejection = useShownRejection(feed.rejected, market.feedClosed);

  const ladder = (() => {
    if (replay.kind === "none") {
      if (isReplayGap(replay)) return <ReplayGapEmpty at={replay.at} gap={replay.gap} actions={replayActions} />;
      return replay.edge !== undefined ? <HistoryEdgeEmpty edge={replay.edge} /> : <EmptyState title={replay.reason} />;
    }
    if (replay.kind === "past") {
      const ref = market.replayRef!;
      const rows = rowsPerSide >= ROWS_ABOVE_BASE ? market.pastRows : withVisibleRepeats(visibleLadderRows(market.pastRows, rowsPerSide), replay.lastPrice);
      const infoLines = placeInfoItems(rows, replayInfoItems({ previousClose: ref.previousClose, dayPrices: replay.dayPrices }, pager.flipped));
      return <PastPriceLadder id={id} code={code} tickRule={market.tickRule} rows={rows} firstBidIndex={rowsPerSide} previousClose={ref.previousClose} dayPrices={replay.dayPrices} limits={ref.bounds} rateShown={rate} expectedPrice={null} rowSlots={{ infoCard: replayInfoSlot(infoLines, pager), infoLineCount: infoLines.length, bottomLeft: replayTradeSlot(replay.trades, ref.previousClose, highlightThreshold) }} />;
    }
    if (liveView === null || market.liveQuotes === null) return feed.snapshotFailed ? <ErrorState message="호가를 불러오지 못했습니다" retry={feed.retry} /> : <Skeleton label="호가 불러오는 중" shape="line" rows={10} />;
    const infoSlots = placeInfoItems(liveRows, market.info);
    return <PriceLadder rows={liveRows} firstBidIndex={rowsPerSide} previousClose={feed.previousClose} dayPrices={feed.dayPrices} limits={market.bounds} rateShown={rate} expectedPrice={market.expected?.price ?? null} rowSlots={{ infoCard: infoSlot(infoSlots, pager), bottomLeft: tradeSlot(trades, feed.previousClose, highlightThreshold) }} onPriceClick={hasMatchingNormalOrder ? handlePriceClick : undefined} />;
  })();

  return (
    <div className="bk" data-testid="book-window" data-symbol={code} data-connected={feed.connected || market.feedClosed ? "" : undefined} data-rate-hidden={rate ? undefined : ""} data-ladder-density={resolvedLadderDensity} data-replay={replay.kind === "live" ? undefined : replay.kind}>
      {collapsed ? (
        <>
          <WindowHeadSlot windowId={id} slot="badges">
            {market.symbolInfo?.nxtEnabled === true && (
              <span className="mw-head-nxt" data-testid="market-symbol-nxt"><Badge>NXT</Badge></span>
            )}
          </WindowHeadSlot>
          <WindowHeadSlot windowId={id} slot="tools">{settingsPopover}</WindowHeadSlot>
        </>
      ) : replay.kind === "live" ? (
        <MarketHead windowId={id} code={code} venue={market.venue} lastPrice={feed.lastPrice} priceWithheld={market.pricesWithheld} previousClose={feed.previousClose} badges trailing={settingsPopover} />
      ) : (
        <SymbolHead windowId={id} code={code} name={market.symbolInfo?.name ?? null} lastPrice={market.headPrice} previousClose={market.headPreviousClose} nxtTraded={market.symbolInfo?.nxtEnabled === true} marginRate={market.symbolInfo?.marginRate} mock={false} testIdPrefix="market-symbol" trailing={settingsPopover} />
      )}
      {replay.kind === "live" && <RelayLimitNotice code={code} />}
      {(view !== null || headTime !== null) && (expectedBarActive ? (
        <ExpectedHeaderBar viState={viState} auctionState={auctionState} previousClose={market.headPreviousClose} panelControl={expectedPanel.headerControl} variant="book" />
      ) : expectedPanel.latch.phase === "ended_hold" ? (
        <ExpectedEndedHeaderBar ended={expectedPanel.latch.ended} control={expectedPanel.endedControl} variant="book" />
      ) : (
        <BookColumnHead
          replayTime={headTime}
          endedChip={expectedPanel.latch.phase === "ended_chip" ? expectedPanel.latch.ended : null}
          endedExpanded={expectedPanel.endedControl.expanded}
          onToggleEnded={expectedPanel.endedControl.onToggle}
        />
      ))}
      <div ref={ladderBox} className="bk-ladder" data-divider={divider ? "" : undefined} data-state={view === null ? "" : undefined}>
        <ExpectedMiniPanelAnchor
          view={expectedPanel.view}
          previousClose={market.headPreviousClose}
          inset="book"
          onClose={expectedPanel.onClosePanel}
        />
        {ladder}
        <ExpectedDockedPanel
          view={expectedPanel.view}
          previousClose={market.headPreviousClose}
        />
      </div>
      <LadderFooter
        className="mw-strip"
        testId="book-totals"
        view={footer.view}
        ask={footer.totals.ask}
        bid={footer.totals.bid}
        onToggle={footer.toggle}
        left={<TotalFigure testId="book-total-ask" side="ask" view={footer.view} value={footer.totals.ask} description={footer.totals.description} />}
        right={<TotalFigure testId="book-total-bid" side="bid" view={footer.view} value={footer.totals.bid} description={footer.totals.description} />}
      />
      <BookStatusBar
        rejection={rejection}
        replay={replay}
        replayEnabled={market.replayEnabled}
        liveNotice={otherLinkTickReplay ? "실시간 · 다른 연동 색에서 틱 복기 중" : null}
        closingNote={market.closingNote}
      />
    </div>
  );
}

function BookColumnHead({
  replayTime,
  endedChip,
  endedExpanded,
  onToggleEnded,
}: {
  readonly replayTime: ReplayHeadTimeView | null;
  readonly endedChip: EndedSessionSnapshot | null;
  readonly endedExpanded: boolean;
  readonly onToggleEnded: () => void;
}) {
  if (replayTime !== null) {
    return (
      <ColHead className="mw-lhead" data-testid="book-column-head">
        <ReplayHeadTime {...replayTime} />
      </ColHead>
    );
  }
  if (endedChip !== null) {
    return (
      <ColHead className="mw-lhead" data-testid="book-column-head">
        <ExpectedEndedChip ended={endedChip} expanded={endedExpanded} onToggle={onToggleEnded} />
      </ColHead>
    );
  }
  return null;
}

export function BookWindow({ id }: { id: WindowId }) {
  const pager = useInfoPager();
  return <MarketWindowGate id={id}>{(code) => <BookBody key={code} id={id} code={code} pager={pager} />}</MarketWindowGate>;
}
