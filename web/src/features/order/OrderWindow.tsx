import { memo, useCallback, useId, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { ordersRuntime } from "../../orders/start";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { useStableCallback } from "../../lib/useStableCallback";
import { createValueStore, useStoreValue } from "../../lib/valueStore";
import { useLayoutStore } from "../../stores/layout";
import { publishPricePick, useHasMatchingNormalOrder } from "../../stores/pricePick";
import { useLadderDensity, useOrderSettings, useTradeHighlightThreshold, useUiStore } from "../../stores/ui";
import { useCallAuctionSession } from "../../stores/callAuctionSession";
import { type WindowReplayActions, useWindowReplayActions } from "../book-replay/useWindowReplayActions";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { useFillAccount } from "../replay-fills/useFillAccount";
import { useLadderFills, useReplayMoment } from "../replay-fills/useLadderFills";
import { useLadderOrders } from "../replay-fills/useLadderOrders";
import { useReplayHolding } from "../replay-fills/useReplayFills";
import { isReplayGap, ReplayGapEmpty, replayHeadTimeOf } from "../market-window/ReplayHead";
import { useTradeSoundWatch } from "../../stores/tradeSound";
import { useViSession } from "../../stores/viSession";
import { useBookReplayOrderLockPlaying } from "../book-replay/useBookReplay";
import { buildLadderRows, defaultLadderPrices, type LadderPrices, type LadderRow } from "../market-window/ladder";
import { infoSlot, replayInfoSlot, replayTradeSlot, tradeSlot } from "../market-window/LadderSlots";
import { StockSymbolGate, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { LadderFooter, TotalFigure } from "../market-window/parts";
import { placeInfoItems, replayInfoItems } from "../market-window/quoteInfo";
import { type InfoPager, type LadderFooterModel, useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { EmptyState, ErrorState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { useWindowVisible } from "../workspace/windowVisibility";
import { AccountBand, type AccountPanelKind } from "./AccountBand";
import { averageRowPrice, heldNowOf, type HoldingView, type ProfitUnit, thenAveragePrice, toggledUnit } from "./holdingSummary";
import { ChevronIcon } from "../../ui/icons";
import { BuyableChip, HoldingSummary } from "./HoldingSummary";
import { orderEntryKey } from "../../layout/windows/orderEntries";
import { emptyScrollMemory, type HoverCell, type LadderActions, OrderLadder, OrderReplayHead } from "./OrderLadder";
import { type BuyRatioPercent, type PriceGroup, type PriceKey, typedQuantity } from "./orderRules";
import { ladderRowHeightPx, type PresetMode } from "../../layout/windows/orderSettings";
import { OrderSettingsPopover } from "./OrderSettingsPopover";
import { OrderStatusBar } from "./OrderStatusBar";
import { UnresolvedOrders } from "./UnresolvedOrders";
import { OrderTotalCell } from "./OrderTotals";
import { QuantityRow } from "./QuantityRow";
import { ReplayLockRow } from "./ReplayLockRow";
import { REPLAY_LOCKED_TEXT } from "./statusText";
import { canAmend, supportedRoutes } from "../../orders/order/orderCapabilities";
import { OrderConfirm } from "./OrderConfirm";
import { OrderLockBand } from "./OrderLockBand";
import { type OrderDrag, useOrderDrag } from "./useOrderDrag";
import { type OrderSessionAccount, useOrderSession, useOrderSessionAccount } from "./useOrderSession";

const DEFAULT_ORDER_QUANTITY = 10;
const EMPTY_ROWS: readonly LadderRow[] = [];

function useHeldWhile<T>(value: T, hold: boolean, same: (a: T, b: T) => boolean = Object.is): T {
  const [held, setHeld] = useState(value);
  if (!hold && !same(held, value)) setHeld(value);
  return hold ? held : value;
}

const sameLadderPrices = (a: LadderPrices | null, b: LadderPrices | null): boolean =>
  a === b || (a !== null && b !== null && a.sidesSplit === b.sidesSplit && a.prices.length === b.prices.length && a.prices.every((price, row) => price === b.prices[row]));

interface OrderFooterProps {
  readonly footer: LadderFooterModel;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly writable: boolean;
  readonly replayLocked: boolean;
  readonly actions: { cancelOne(orderNo: string): void; cancelGroups(keys: readonly PriceKey[]): void };
  readonly drag: OrderDrag;
}

const OrderFooter = memo(function OrderFooter({ footer, groups, writable, replayLocked, actions, drag }: OrderFooterProps) {
  return (
    <LadderFooter
      className="od-footer"
      testId="order-totals"
      view={footer.view}
      ask={footer.totals.ask}
      bid={footer.totals.bid}
      onToggle={footer.toggle}
      left={(
        <>
          {!replayLocked && <OrderTotalCell side="sell" groups={groups} writable={writable} actions={actions} drag={drag} />}
          <TotalFigure testId="order-total-ask" side="ask" view={footer.view} value={footer.totals.ask} description={footer.totals.description} />
        </>
      )}
      right={(
        <>
          <TotalFigure testId="order-total-bid" side="bid" view={footer.view} value={footer.totals.bid} description={footer.totals.description} />
          {!replayLocked && <OrderTotalCell side="buy" groups={groups} writable={writable} actions={actions} drag={drag} />}
        </>
      )}
    />
  );
});

function SummaryToggle({ summaryId, open, onToggle }: { summaryId: string; open: boolean; onToggle: (open: boolean) => void }) {
  const label = open ? "보유 요약 접기" : "보유 요약 펼치기";
  return (
    <button type="button" className="od-summary-toggle" aria-controls={summaryId} aria-expanded={open} aria-label={label} title={label} data-testid="order-summary-toggle" onClick={() => onToggle(!open)}>
      <ChevronIcon size={14} />
    </button>
  );
}

function OrderBody({
  id,
  code,
  infoPager,
  account,
  replayActions,
  accountPanel,
  onAccountPanelChange,
  summaryOpen,
  onSummaryOpenChange,
}: {
  id: WindowId;
  code: SymbolCode;
  infoPager: InfoPager;
  account: OrderSessionAccount;
  replayActions: WindowReplayActions | null;
  accountPanel: AccountPanelKind | null;
  onAccountPanelChange: (next: AccountPanelKind | null) => void;
  summaryOpen: boolean;
  onSummaryOpenChange: (open: boolean) => void;
}) {
  const windowVisible = useWindowVisible();
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const rememberEntry = useUiStore((s) => s.rememberOrderEntry);
  const market = useLadderMarket(code, infoPager, settings.skipSpreadGap, id, { pollWhileCut: account.access.open });
  const { feed, replay, replayLocked, liveView, liveQuotes, bounds, tickRule, footer, trades, symbolInfo } = market;
  const replayPlaying = useBookReplayOrderLockPlaying(code, id);
  useTradeSoundWatch(code, windowVisible && replay.kind === "live");
  const headTime = replayHeadTimeOf(replay);
  const windowLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const hasMatchingNormalOrder = useHasMatchingNormalOrder(id, code);
  const handlePriceClick = useCallback((price: number) => {
    publishPricePick({ symbol: code, link: windowLink, price, sourceKind: "order" });
  }, [code, windowLink]);
  const entryKey = useLayoutStore((s) => orderEntryKey(s.layout.id, id, code));
  const [kept] = useState(() => { const { prefs } = useUiStore.getState(); return prefs.orderSettings.keepLastEntry ? prefs.orderEntries[entryKey] ?? null : null; });
  const [input, setInput] = useState(kept === null ? String(DEFAULT_ORDER_QUANTITY) : String(kept.quantity));
  const [buyRatio, setBuyRatio] = useState<BuyRatioPercent | null>(null);
  const [hover] = useState(() => createValueStore<HoverCell | null>(null));
  const [hoveredPrice] = useState(() => createValueStore<number | null>(null));
  const [profitUnit, setProfitUnit] = useState<ProfitUnit>("won");
  const ladder = useRef<HTMLDivElement>(null);
  const ladderScroll = useRef(emptyScrollMemory());
  if (replayLocked) ladderScroll.current.restore = true;

  const liveLadder = liveQuotes ? defaultLadderPrices({ ...liveQuotes, bounds, tickRule, skipSpreadGap: settings.skipSpreadGap }) : null;
  const replayViewingPast = replay.kind !== "live";
  const quantity = typedQuantity(input);
  const buyRatioActive = settings.presetMode === "buy" ? buyRatio : null;
  const clearBuyRatio = useCallback(() => setBuyRatio(null), []);
  const session = useOrderSession(account, { id, code, market, entry: { quantity, buyRatio: buyRatioActive, onBuyRatioSpent: clearBuyRatio } });
  const { choice, route, access, funding, balance, data, holding, sellOrdered, writable, canOrder, commands, accountRef, accountText, referencePrice, nxtNotTraded, exitReplay } = session;
  const { mock, venue: orderVenue } = route;
  const replayMoment = useReplayMoment(useWorkspaceReplayCursor(code, id));
  const fillAccount = useFillAccount(choice.current);
  const thenHolding = useReplayHolding(code, replayViewingPast ? replayMoment : null, fillAccount, heldNowOf(balance, choice.current === null || access.open, code));
  const ladderFills = useLadderFills(code, replay.kind === "past" ? replayMoment : null, fillAccount, tickRule);
  const ladderOrders = useLadderOrders(code, replay.kind === "past" ? replayMoment : null, fillAccount);
  const drag = useOrderDrag(ladder, (source, outcome) => commands.drop(source, outcome), canAmend(route.capabilities));
  const dragging = useStoreValue(drag.views, (view) => view !== null);
  const heldLadder = useHeldWhile(liveLadder, dragging, sameLadderPrices);

  const liveRows: readonly LadderRow[] =
    replay.kind === "live" && liveQuotes && heldLadder
      ? buildLadderRows(heldLadder.prices, liveQuotes, heldLadder.sidesSplit)
      : EMPTY_ROWS;
  const rows = replay.kind === "past" ? market.pastRows : liveRows;
  const highlightThreshold = useTradeHighlightThreshold();
  const pastRowSlots = useMemo(
    () => {
      if (replay.kind !== "past") return undefined;
      const lines = placeInfoItems(rows, replayInfoItems({ previousClose: market.headPreviousClose, dayPrices: replay.dayPrices }, infoPager.flipped));
      return { infoCard: replayInfoSlot(lines, infoPager), bottomLeft: replayTradeSlot(replay.trades, market.headPreviousClose, highlightThreshold) };
    },
    [replay, rows, infoPager, market.headPreviousClose, highlightThreshold],
  );
  const infoSlots = replay.kind === "live" ? placeInfoItems(rows, market.info) : [];
  const averagePrice = useMemo(() => {
    if (!settings.averageDot) return null;
    if (replayViewingPast) return thenAveragePrice(thenHolding, rows.map((row) => row.price));
    return replayLocked ? null : averageRowPrice(rows.map((row) => row.price), holding?.averagePrice ?? null);
  }, [settings.averageDot, replayViewingPast, thenHolding, replayLocked, rows, holding?.averagePrice]);
  const holdingView = useMemo<HoldingView>(
    () => (replayViewingPast ? { kind: "then", holding: thenHolding, price: market.headPrice } : replayLocked ? { kind: "now_during_replay" } : { kind: "live" }),
    [replayViewingPast, thenHolding, market.headPrice, replayLocked],
  );

  const changePresetMode = useStableCallback((presetMode: PresetMode) => {
    setBuyRatio(null);
    const { prefs } = useUiStore.getState();
    setSettings({ ...prefs.orderSettings, presetMode });
  });
  const changeInput = useStableCallback((nextInput: string) => {
    setBuyRatio(null);
    setInput(nextInput);
    if (!useUiStore.getState().prefs.orderSettings.keepLastEntry) return;
    const nextQuantity = typedQuantity(nextInput);
    if (nextQuantity > 0) rememberEntry(entryKey, { quantity: nextQuantity, usedAt: Date.now() });
  });
  const toggleProfitUnit = useCallback(() => setProfitUnit(toggledUnit), []);

  const ladderActions = useMemo<LadderActions>(
    () => ({ place: commands.place, cancelOne: commands.cancelOne, cancelGroups: commands.cancelGroups }),
    [commands.place, commands.cancelOne, commands.cancelGroups],
  );
  const totalsActions = useMemo(
    () => ({ cancelOne: commands.cancelOne, cancelGroups: commands.cancelGroups }),
    [commands.cancelOne, commands.cancelGroups],
  );
  const hasHolding = holding !== null;
  const summaryId = useId();
  const bandTrailing = useMemo(
    () => (
      <>
        <SummaryToggle summaryId={summaryId} open={summaryOpen} onToggle={onSummaryOpenChange} />
        <OrderSettingsPopover settings={settings} venue={orderVenue} routes={supportedRoutes(route.capabilities)} mock={mock} nxtNotTraded={nxtNotTraded} holding={hasHolding} onChange={setSettings} />
      </>
    ),
    [summaryId, summaryOpen, onSummaryOpenChange, settings, orderVenue, route.capabilities, mock, nxtNotTraded, hasHolding, setSettings],
  );
  const bandSummary = useMemo(
    () => <HoldingSummary id={summaryId} holding={holding} sellOrdered={sellOrdered} unit={profitUnit} onUnit={toggleProfitUnit} onFill={changeInput} view={holdingView} />,
    [summaryId, holding, sellOrdered, profitUnit, toggleProfitUnit, changeInput, holdingView],
  );
  const bandFunds = useMemo(
    () => <BuyableChip account={accountRef} accountText={accountText} balance={data.balance} orderable={data.orderable} funding={funding} credit={data.credit} buyableProblem={data.buyableProblem} view={holdingView} />,
    [accountRef, accountText, data.balance, data.orderable, funding, data.credit, data.buyableProblem, holdingView],
  );
  const shownLadder = replay.kind === "past" || (replay.kind === "live" && liveView !== null);
  const viState = useViSession(code, market.venueVi, market.expected, replay.kind === "live", shownLadder, market.liveView?.t ?? null);
  const auctionState = useCallAuctionSession(code, market.venue, symbolInfo?.nxtEnabled === true, market.expected, replay.kind === "live" && shownLadder && viState.kind === "inactive", market.liveView?.t ?? null);

  const resolvedLadderDensity = useLadderDensity();
  const rowHeightPx = ladderRowHeightPx(resolvedLadderDensity);

  return (
    <div className="od" data-testid="order-window" data-symbol={code} data-venue={orderVenue} data-quote-venue={market.venue} data-writable={canOrder ? "" : undefined} data-replay-locked={replayLocked ? "" : undefined} data-rate-hidden={settings.rate ? undefined : ""} data-ladder-density={resolvedLadderDensity} data-replay={replay.kind === "live" ? undefined : replay.kind} data-summary-open={summaryOpen ? "" : undefined}>
      <OrderLockBand broker={choice.current?.broker ?? null} />
      {access.reason && (
        <div className="od-gate" role="status" data-testid="order-gate">
          <span>{access.reason}</span>
          <button type="button" className="od-link" onClick={() => openSystemSettings("kiwoom")}>시스템 설정 열기</button>
        </div>
      )}
      <AccountBand
        windowId={id}
        symbolCode={code}
        symbolName={symbolInfo?.name ?? null}
        nxtTraded={symbolInfo?.nxtEnabled === true}
        marginRate={symbolInfo?.marginRate}
        choice={choice}
        onPick={session.pickAccount}
        maskAccount={settings.maskAccount}
        openOrders={data.openOrders}
        balance={data.balance}
        funding={funding}
        holding={holding}
        executions={data.executions}
        writable={canOrder}
        cancelDisabledTitle={replayLocked ? REPLAY_LOCKED_TEXT : undefined}
        mock={mock}
        onCancel={commands.cancelOne}
        panel={accountPanel}
        onPanelChange={onAccountPanelChange}
        trailing={bandTrailing}
        summary={bandSummary}
        funds={bandFunds}
      />
      {replayLocked ? (
        <ReplayLockRow playing={replayPlaying} onExit={exitReplay} />
      ) : (
        <QuantityRow
          input={input}
          mode={settings.presetMode}
          buyRatio={buyRatioActive}
          amountPresets={settings.amountPresets}
          referencePrice={referencePrice}
          hoveredPrice={hoveredPrice}
          buying={data.capacity.buying}
          sellableRemaining={data.capacity.sellableQuantity}
          hasHolding={hasHolding}
          onMode={changePresetMode}
          onInput={changeInput}
          onBuyRatio={setBuyRatio}
        />
      )}
      <div className="bk-ladder od-ladder-wrap" data-orders-stale={data.problem?.ordersStale ? "" : undefined} data-state={shownLadder ? undefined : ""}>
        {replay.kind === "none" ? (
          <>
            {headTime !== null && <OrderReplayHead replayTime={headTime} />}
            {isReplayGap(replay) ? <ReplayGapEmpty at={replay.at} gap={replay.gap} actions={replayActions} /> : <EmptyState title={replay.reason} />}
          </>
        ) : shownLadder ? (
          <OrderLadder windowId={id} sessionScope={`${code}:${market.venue}`} lastPrice={replay.kind === "live" ? feed.lastPrice : null} lastPriceAt={replay.kind === "live" ? feed.lastPriceAt : null} rows={rows} previousClose={market.headPreviousClose} groups={data.groups} replayGroups={replay.kind === "past" ? ladderOrders : null} writable={writable} replayLocked={replayLocked} amendable={canAmend(route.capabilities)} onReplayBlocked={commands.notifyReplayLocked} replayTime={headTime} scrollMemory={ladderScroll} previewQuantity={quantity} buyRatio={buyRatioActive} buying={data.capacity.buying} hover={hover} hoveredPrice={hoveredPrice} averagePrice={averagePrice} averageLabel={replayViewingPast ? "당시 평단가" : "평단가"} fills={replay.kind === "past" ? ladderFills : null} dayPrices={replay.kind === "past" ? replay.dayPrices : feed.dayPrices} limits={market.replayRef?.bounds ?? market.bounds} divider={settings.divider} rateShown={settings.rate} rowHeightPx={rowHeightPx} ladder={ladder} drag={drag} expectedPrice={market.expected?.price ?? null} viState={viState} auctionState={auctionState} rowSlots={replay.kind === "past" ? pastRowSlots : { infoCard: infoSlot(infoSlots, infoPager), bottomLeft: tradeSlot(trades, feed.previousClose, highlightThreshold) }} actions={ladderActions} onPriceClick={replay.kind === "live" && !replayLocked && hasMatchingNormalOrder ? handlePriceClick : undefined} />
        ) : feed.snapshotFailed ? (
          <ErrorState message="호가를 불러오지 못했습니다" retry={feed.retry} />
        ) : (
          <EmptyState kind="waiting" title="호가를 기다리는 중입니다" />
        )}
        <UnresolvedOrders accountRef={accountRef} />
      </div>
      <OrderFooter
        footer={footer}
        groups={data.groups}
        writable={writable}
        replayLocked={replayLocked}
        actions={totalsActions}
        drag={drag}
      />
      <OrderStatusBar {...session.statusBar} />
      {commands.confirm && <OrderConfirm request={commands.confirm} onClose={commands.clearConfirm} />}
    </div>
  );
}

function OrderStockWindow({ id, code, infoPager }: { id: WindowId; code: SymbolCode; infoPager: InfoPager }) {
  const account = useOrderSessionAccount(id, code);
  const replayActions = useWindowReplayActions(code, id);
  const [accountPanel, setAccountPanel] = useState<AccountPanelKind | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  return (
    <OrderBody
      key={code}
      id={id}
      code={code}
      infoPager={infoPager}
      account={account}
      replayActions={replayActions}
      accountPanel={accountPanel}
      onAccountPanelChange={setAccountPanel}
      summaryOpen={summaryOpen}
      onSummaryOpenChange={setSummaryOpen}
    />
  );
}

export function OrderWindow({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  const infoPager = useInfoPager();
  if (code === null || isIndexCode(code)) {
    return <StockSymbolGate id={id} code={code} testId="order-symbol-name" />;
  }
  if (ordersRuntime() === null) {
    return (
      <div className="od" data-testid="order-window" data-symbol={code}>
        <EmptyState title="연결 안 됨" />
      </div>
    );
  }
  return <OrderStockWindow id={id} code={code} infoPager={infoPager} />;
}
