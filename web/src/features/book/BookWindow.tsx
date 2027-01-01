import { useWindowHeadSlot, WindowHeadOr } from "../workspace/windowHeadSlot";
import { useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useLadderDensity, useOrderSettings, useUiStore } from "../../stores/ui";
import { useQuoteLateSecs } from "../../feed/quoteLag";
import { useTradeSoundWatch } from "../../stores/tradeSound";
import { MarketHead } from "../market-window/MarketHead";
import { useShownRejection } from "../market-window/feedStatus";
import { BookStatusBar } from "../market-window/MarketStatusBar";
import { RelayLimitNotice } from "../relay-limits/RelayLimitNotice";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { LadderFooter, TotalFigure } from "../market-window/LadderFooter";
import { PriceLadder } from "../market-window/PriceLadder";
import { PriceLinkScope } from "../market-window/PriceLinkScope";
import { ReplayNoneEmpty } from "../market-window/ReplayHead";
import { SymbolHead } from "../market-window/SymbolHead";
import { type InfoPager, type LadderMarket, useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { type LadderRowsView, useLadderView, useObservedLadderFills } from "../market-window/useLadderView";
import { ExpectedDockedPanel, ExpectedMiniPanelAnchor } from "../expected-history/ExpectedPanelView";
import { useExpectedPanel } from "../expected-history/useExpectedPanel";
import type { EndedSessionSnapshot } from "../expected-history/useExpectedSessionLatch";
import { ladderRowHeightPx } from "../../layout/windows/orderSettings";
import { ExpectedEndedChip, ExpectedEndedHeaderBar, ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import { ErrorState, Skeleton } from "../overlay/State";
import { ColHead } from "../ui/ColHead";
import { useWindowReplayActions } from "../book-replay/useWindowReplayActions";
import { useOtherLinkTickReplay } from "../tick-replay/scope";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { useWindowVisible } from "../workspace/windowVisibility";
import { useWaitingAlertPrices } from "../price-alerts/useWaitingAlerts";
import { LadderPriceMenu } from "../price-order/LadderPriceMenu";
import { useLadderPriceMenu } from "../price-order/useLadderPriceMenu";
import { BookSettingsPopover } from "./BookSettingsPopover";
import { useOwnOrders } from "./useOwnOrders";
import { useLadderCenterScroll } from "../market-window/useLadderCenterScroll";

function PastPriceLadder({ id, code, market, ladder, rateShown }: { id: WindowId; code: SymbolCode; market: LadderMarket; ladder: LadderRowsView; rateShown: boolean }) {
  const fills = useObservedLadderFills(market, code, id);
  return <PriceLadder {...ladder} rateShown={rateShown} fills={fills} />;
}

function BookBody({ id, code, pager }: { id: WindowId; code: SymbolCode; pager: InfoPager }) {
  const collapsed = useSymbolRowCollapsed(id);
  const titledByHead = useWindowHeadSlot(id, "inline") !== null;
  const windowVisible = useWindowVisible();
  const ladderBox = useRef<HTMLDivElement>(null);
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const { divider, skipSpreadGap, rate } = settings;
  const resolvedLadderDensity = useLadderDensity();
  const rowHeightPx = ladderRowHeightPx(resolvedLadderDensity);
  const market = useLadderMarket(code, pager, skipSpreadGap, id);
  const otherLinkTickReplay = useOtherLinkTickReplay(id, code);
  const { feed, replay, footer, view } = market;
  const replayActions = useWindowReplayActions(code, id);
  useTradeSoundWatch(code, windowVisible && replay.kind === "live");
  const { body, rows, expected } = useLadderView(market, { code, windowId: id, pager, pickSource: "book" });
  useLadderCenterScroll(ladderBox, rows, { rowHeightPx });
  const { viState, auctionState, active: expectedBarActive } = expected;
  const expectedPanel = useExpectedPanel({
    windowId: id,
    scopeKey: `${code}:${market.venue}`,
    viState,
    auctionState,
    containerRef: ladderBox,
    rows,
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
  const priceMenu = useLadderPriceMenu(body.kind === "live" && !market.replayLocked);
  const alertPrices = useWaitingAlertPrices(code);
  const ownOrders = useOwnOrders(code, windowVisible && replay.kind === "live");
  const rejection = useShownRejection(feed.rejected, market.feedClosed);
  const lateSecs = useQuoteLateSecs(code);

  const ladder =
    body.kind === "replayNone" ? <ReplayNoneEmpty replay={body.replay} actions={replayActions} />
    : body.kind === "past" ? <PastPriceLadder id={id} code={code} market={market} ladder={body.ladder} rateShown={rate} />
    : body.kind === "live" ? <PriceLadder {...body.ladder} rateShown={rate} onPriceMenu={priceMenu.onPriceMenu} alertPrices={alertPrices} ownOrders={ownOrders} />
    : body.failed ? <ErrorState message="호가를 불러오지 못했습니다" retry={body.retry} />
    : <Skeleton label="호가 불러오는 중" shape="line" rows={10} />;

  return (
    <div className="bk" data-testid="book-window" data-symbol={code} data-connected={feed.connected || market.feedClosed ? "" : undefined} data-rate-hidden={rate ? undefined : ""} data-ladder-density={resolvedLadderDensity} data-replay={replay.kind === "live" ? undefined : replay.kind}>
      {titledByHead ? (
        <WindowHeadOr windowId={id} slot="inline">{settingsPopover}</WindowHeadOr>
      ) : collapsed ? (
        <SymbolHead windowId={id} code={code} name={market.symbolInfo?.name ?? null} lastPrice={null} previousClose={null} tagged={market.symbolInfo ?? null} mock={false} withPrice={false} testIdPrefix="market-symbol" trailing={settingsPopover} />
      ) : replay.kind === "live" ? (
        <MarketHead windowId={id} code={code} venue={market.venue} lastPrice={feed.lastPrice} priceWithheld={market.pricesWithheld} previousClose={feed.previousClose} badges trailing={settingsPopover} />
      ) : (
        <SymbolHead windowId={id} code={code} name={market.symbolInfo?.name ?? null} lastPrice={market.headPrice} previousClose={market.headPreviousClose} tagged={market.symbolInfo ?? null} mock={false} testIdPrefix="market-symbol" trailing={settingsPopover} />
      )}
      {replay.kind === "live" && <RelayLimitNotice code={code} />}
      {view !== null && (expectedBarActive ? (
        <ExpectedHeaderBar viState={viState} auctionState={auctionState} previousClose={market.headPreviousClose} panelControl={expectedPanel.headerControl} variant="book" />
      ) : expectedPanel.latch.phase === "ended_hold" ? (
        <ExpectedEndedHeaderBar ended={expectedPanel.latch.ended} control={expectedPanel.endedControl} variant="book" />
      ) : (
        <BookColumnHead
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
      {priceMenu.request !== null && <LadderPriceMenu key={priceMenu.request.seq} code={code} name={market.symbolInfo?.name ?? code} request={priceMenu.request} last={feed.lastPrice} onClose={priceMenu.close} />}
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
        lateSecs={lateSecs}
        liveNotice={otherLinkTickReplay ? "실시간 · 다른 연동 그룹에서 틱 복기 중" : null}
        closingNote={market.closingNote}
      />
    </div>
  );
}

function BookColumnHead({
  endedChip,
  endedExpanded,
  onToggleEnded,
}: {
  readonly endedChip: EndedSessionSnapshot | null;
  readonly endedExpanded: boolean;
  readonly onToggleEnded: () => void;
}) {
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
  return <MarketWindowGate id={id}>{(code) => <PriceLinkScope windowId={id} code={code}><BookBody key={code} id={id} code={code} pager={pager} /></PriceLinkScope>}</MarketWindowGate>;
}
