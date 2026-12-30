import { useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { SIDE_LABEL } from "../../lib/orderSide";
import { ordersRuntime } from "../../orders/start";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { useStableCallback } from "../../lib/useStableCallback";
import { createValueStore, useStoreValue } from "../../lib/valueStore";
import { useLayoutStore } from "../../stores/layout";
import { useLadderDensity, useOrderSettings, useUiStore } from "../../stores/ui";
import { type WindowReplayActions, useWindowReplayActions } from "../book-replay/useWindowReplayActions";
import { useLadderOrders } from "../replay-fills/useLadderOrders";
import { useReplayHolding } from "../replay-fills/useReplayFills";
import { ReplayNoneEmpty } from "../market-window/ReplayHead";
import { useTradeSoundWatch } from "../../stores/tradeSound";
import { useBookReplayOrderLockPlaying } from "../book-replay/useBookReplay";
import { StockSymbolGate, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { LadderFooter, TotalFigure } from "../market-window/LadderFooter";
import { type InfoPager, type LadderFooterModel, useInfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { useLadderReplayFills, useLadderView } from "../market-window/useLadderView";
import { PriceLinkScope } from "../market-window/PriceLinkScope";
import { EmptyState, ErrorState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { useWaitingAlertPrices } from "../price-alerts/useWaitingAlerts";
import { LadderPriceMenu } from "../price-order/LadderPriceMenu";
import { SignalPane } from "../price-order/SignalPane";
import { useLadderPriceMenu } from "../price-order/useLadderPriceMenu";
import { WindowHeadSlot } from "../workspace/windowHeadSlot";
import { useWindowVisible } from "../workspace/windowVisibility";
import { AccountBand } from "./AccountBand";
import { type AccountPanelKind, AccountTabs } from "./AccountTabs";
import { averageRowPrice, heldNowOf, type HoldingView, type ProfitUnit, thenAveragePrice, toggledUnit, quantityNowOf } from "./holdingSummary";
import { BuyableChip } from "./HoldingSummary";
import { orderEntryKey } from "../../layout/windows/orderEntries";
import { type HoverCell, type LadderActions, OrderLadder } from "./OrderLadder";
import { type BuyRatioPercent, type DragOutcome, type DragSource, orderQuantityForPrice, type PriceGroup, type PriceKey, quantityForAmount, stopGroupOf, typedQuantity } from "./orderRules";
import { AMOUNT_UNIT_WON, ladderRowHeightPx, type PresetMode } from "../../layout/windows/orderSettings";
import { OrderSettingsPopover } from "./OrderSettingsPopover";
import { OrderStatusBar } from "./OrderStatusBar";
import { UnresolvedOrders } from "./UnresolvedOrders";
import { AfterHoursTotalCell, type AfterHoursCellProps, OrderTotalCell } from "./OrderTotals";
import { afterHoursBasis, afterHoursName, afterHoursQuantityReference, closePriceOf } from "./afterHoursOrder";
import { afterHoursGateNow, useAfterHoursOrderGate } from "./useAfterHoursOrderGate";
import { afterHoursPriceBlock } from "./orderCheck";
import { QuantityRow } from "./QuantityRow";
import { ReplayLockRow } from "./ReplayLockRow";
import { REPLAY_LOCKED_TEXT } from "./statusText";
import { canAmend, supportedRoutes } from "../../orders/order/orderCapabilities";
import { useOrderKeyMissing } from "./KeyGate";
import { KeylessOrderWindow } from "./KeylessOrderWindow";
import { OrderConfirm } from "./OrderConfirm";
import { OrderLockBand } from "./OrderLockBand";
import { krxLastNow, useKrxLast } from "./krxLast";
import { type OrderDrag, useOrderDrag } from "./useOrderDrag";
import { type OrderSessionAccount, referencePriceOf, useOrderSession, useOrderSessionAccount } from "./useOrderSession";

const DEFAULT_ORDER_QUANTITY = 10;
interface AmountPick {
  readonly man: number;
  readonly closeMode: boolean;
  readonly quantity: number;
}

type AfterHoursFooter = Omit<AfterHoursCellProps, "side" | "drag" | "orderTitle" | "onPlace"> & { readonly orderTitle: (side: OrderSide) => string; readonly place: (side: OrderSide) => void };

interface OrderFooterProps {
  readonly footer: LadderFooterModel;
  readonly afterHours: AfterHoursFooter | null;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly stops: ReadonlyMap<string, PriceGroup>;
  readonly writable: boolean;
  readonly replayLocked: boolean;
  readonly actions: { cancelOne(orderNo: string): void; cancelGroups(keys: readonly PriceKey[]): void };
  readonly drag: OrderDrag;
}

function FooterTotalCell({ side, afterHours, groups, stops, writable, actions, drag }: { side: OrderSide; afterHours: AfterHoursFooter | null; groups: ReadonlyMap<string, PriceGroup>; stops: ReadonlyMap<string, PriceGroup>; writable: boolean; actions: OrderFooterProps["actions"]; drag: OrderDrag }) {
  if (afterHours === null) return <OrderTotalCell side={side} groups={groups} stops={stops} writable={writable} actions={actions} drag={drag} />;
  const { orderTitle, place, ...cell } = afterHours;
  return <AfterHoursTotalCell side={side} orderTitle={orderTitle(side)} onPlace={place} drag={drag} {...cell} />;
}

const OrderFooter = memo(function OrderFooter({ footer, afterHours, groups, stops, writable, replayLocked, actions, drag }: OrderFooterProps) {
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
          {!replayLocked && <FooterTotalCell side="sell" afterHours={afterHours} groups={groups} stops={stops} writable={writable} actions={actions} drag={drag} />}
          <TotalFigure testId="order-total-ask" side="ask" view={footer.view} value={footer.totals.ask} description={footer.totals.description} />
        </>
      )}
      right={(
        <>
          <TotalFigure testId="order-total-bid" side="bid" view={footer.view} value={footer.totals.bid} description={footer.totals.description} />
          {!replayLocked && <FooterTotalCell side="buy" afterHours={afterHours} groups={groups} stops={stops} writable={writable} actions={actions} drag={drag} />}
        </>
      )}
    />
  );
});

function OrderBody({
  id,
  code,
  infoPager,
  account,
  replayActions,
  accountPanel,
  onAccountPanelChange,
}: {
  id: WindowId;
  code: SymbolCode;
  infoPager: InfoPager;
  account: OrderSessionAccount;
  replayActions: WindowReplayActions | null;
  accountPanel: AccountPanelKind | null;
  onAccountPanelChange: (next: AccountPanelKind | null) => void;
}) {
  const windowVisible = useWindowVisible();
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const rememberEntry = useUiStore((s) => s.rememberOrderEntry);
  const market = useLadderMarket(code, infoPager, settings.skipSpreadGap, id, { pollWhileCut: account.access.open });
  const { feed, replay, replayLocked, footer, symbolInfo } = market;
  const replayPlaying = useBookReplayOrderLockPlaying(code, id);
  useTradeSoundWatch(code, windowVisible && replay.kind === "live");
  const entryKey = useLayoutStore((s) => orderEntryKey(s.layout.id, id, code));
  const [kept] = useState(() => { const { prefs } = useUiStore.getState(); return prefs.orderSettings.keepLastEntry ? prefs.orderEntries[entryKey] ?? null : null; });
  const [input, setInput] = useState(kept === null ? String(DEFAULT_ORDER_QUANTITY) : String(kept.quantity));
  const [amountPick, setAmountPick] = useState<AmountPick | null>(null);
  const [buyRatio, setBuyRatio] = useState<BuyRatioPercent | null>(null);
  const [hover] = useState(() => createValueStore<HoverCell | null>(null));
  const [hoveredPrice] = useState(() => createValueStore<number | null>(null));
  const [profitUnit, setProfitUnit] = useState<ProfitUnit>("won");
  const ladder = useRef<HTMLDivElement>(null);

  const replayViewingPast = replay.kind !== "live";
  const afterHoursGate = useAfterHoursOrderGate(account.route.capabilities);
  const closes = useMemo(() => ({ previousClose: feed.previousClose, krxClose: market.krxClose }), [feed.previousClose, market.krxClose]);
  const afterHoursView = footer.view.kind === "afterHours";
  const quantityReference = afterHoursQuantityReference({ afterHoursView, gate: afterHoursGate, closes, currentPrice: referencePriceOf(feed, market.liveQuotes) });
  const closeMode = quantityReference.closeBasis !== null;
  const pickedQuantity = amountPick === null
    ? null
    : amountPick.closeMode === closeMode
      ? amountPick.quantity
      : quantityForAmount(amountPick.man * AMOUNT_UNIT_WON, quantityReference.price);
  const shownInput = pickedQuantity === null ? input : String(pickedQuantity);
  const quantity = typedQuantity(shownInput);
  const priceMenu = useLadderPriceMenu(replay.kind === "live" && !replayLocked);
  const alertPrices = useWaitingAlertPrices(code);
  const entryInput = priceMenu.request === null || amountPick === null ? shownInput : String(quantityForAmount(amountPick.man * AMOUNT_UNIT_WON, priceMenu.request.price) ?? 0);
  const buyRatioActive = settings.presetMode === "buy" ? buyRatio : null;
  const clearBuyRatio = useCallback(() => setBuyRatio(null), []);
  const client = useQueryClient();
  const [stopNear, setStopNear] = useState(false);
  const session = useOrderSession(account, { id, code, market: { ...market, krxLastNow: () => krxLastNow(client, code) }, entry: { quantity: typedQuantity(entryInput), buyRatio: buyRatioActive, onBuyRatioSpent: clearBuyRatio } });
  const { choice, route, access, funding, balance, data, holding, sellOrdered, writable, canOrder, commands, accountRef, accountText, nxtNotTraded, exitReplay } = session;
  const { mock, venue: orderVenue } = route;
  const replayFills = useLadderReplayFills(market, code, id, choice.current);
  const thenHolding = useReplayHolding(code, replayFills.moment, replayFills.account, heldNowOf(balance, choice.current === null || access.open, code));
  const ladderOrders = useLadderOrders(code, replay.kind === "past" ? replayFills.moment : null, replayFills.account, replayFills.ghostGate);
  const dropOrders = (source: DragSource, outcome: DragOutcome) => {
    const stop = stopGroupOf(source);
    if (stop !== null && outcome.kind === "modify") commands.moveOrders(stop.orders, outcome.price, market.tickRule, market.bounds);
    else commands.drop(source, outcome);
  };
  const drag = useOrderDrag(ladder, dropOrders, canAmend(route.capabilities), feed.lastPrice);
  const dragging = useStoreValue(drag.views, (view) => view !== null);
  const stopDragging = useStoreValue(drag.views, (view) => view !== null && stopGroupOf(view.source) !== null);
  const krxLast = useKrxLast(code, windowVisible && (priceMenu.request !== null || stopNear || stopDragging || commands.confirm?.stop === true));
  const { body, rows, expected } = useLadderView(market, { code, windowId: id, pager: infoPager, pickSource: "order", holdRows: dragging });
  const averagePrice = useMemo(() => {
    if (!settings.averageDot) return null;
    if (replayViewingPast) return thenAveragePrice(thenHolding, rows.map((row) => row.price), market.tickRule);
    return replayLocked ? null : averageRowPrice(rows.map((row) => row.price), holding?.averagePrice ?? null, market.tickRule);
  }, [settings.averageDot, replayViewingPast, thenHolding, replayLocked, rows, holding?.averagePrice, market.tickRule]);
  const holdingView = useMemo<HoldingView>(
    () => (replayViewingPast ? { kind: "then", holding: thenHolding, price: market.headPrice, fills: replayFills.summary } : replayLocked ? { kind: "now_during_replay" } : { kind: "live" }),
    [replayViewingPast, thenHolding, market.headPrice, replayFills.summary, replayLocked],
  );

  const changePresetMode = useStableCallback((presetMode: PresetMode) => {
    setBuyRatio(null);
    if (amountPick !== null) {
      setInput(entryInput);
      setAmountPick(null);
    }
    const { prefs } = useUiStore.getState();
    setSettings({ ...prefs.orderSettings, presetMode });
  });
  const pickAmount = useStableCallback((man: number) => {
    const picked = quantityForAmount(man * AMOUNT_UNIT_WON, quantityReference.price) ?? 0;
    setBuyRatio(null);
    setAmountPick({ man, closeMode, quantity: picked });
    if (picked > 0 && useUiStore.getState().prefs.orderSettings.keepLastEntry) rememberEntry(entryKey, { quantity: picked, usedAt: Date.now() });
  });
  const changeInput = useStableCallback((nextInput: string) => {
    setBuyRatio(null);
    setAmountPick(null);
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
  const buying = data.capacity.buying;
  const capabilities = route.capabilities;
  const afterHoursFooter = useMemo<AfterHoursFooter | null>(() => {
    if (footer.view.kind !== "afterHours") return null;
    const gate = afterHoursGate;
    const close = gate.kind === "open" ? closePriceOf(gate.session, closes) : null;
    const quantityFor = (side: OrderSide): number => orderQuantityForPrice(side, close ?? 0, quantity, buying, buyRatioActive);
    return {
      session: footer.view.session,
      groups: data.afterHoursGroups,
      writable: canOrder,
      lockedTitle: gate.kind === "open" ? afterHoursPriceBlock(close)?.text ?? null : gate.title,
      orderTitle: (side) => {
        if (gate.kind !== "open") return "";
        const basis = close === null ? "" : ` · ${afterHoursBasis(gate.session)} ${close.toLocaleString("ko-KR")}원`;
        return `누르면 ${afterHoursName(gate.session)} ${SIDE_LABEL[side]} ${quantityFor(side).toLocaleString("ko-KR")}주${basis} · KRX · 우클릭: 시간외 접수 목록`;
      },
      cancelOrders: commands.cancelOrders,
      cancelOne: commands.cancelOne,
      place: (side) => {
        const now = afterHoursGateNow(capabilities);
        if (now.kind === "open") commands.placeAfterHours(side, { session: now.session, closePrice: closePriceOf(now.session, closes), fillsFrom: now.fillsFrom });
      },
    };
  }, [footer.view, afterHoursGate, closes, buyRatioActive, buying, quantity, capabilities, data.afterHoursGroups, canOrder, commands.cancelOrders, commands.cancelOne, commands.placeAfterHours]);
  const hasHolding = holding !== null;
  const settingsPopover = useMemo(
    () => <OrderSettingsPopover settings={settings} venue={orderVenue} routes={supportedRoutes(route.capabilities)} mock={mock} nxtNotTraded={nxtNotTraded} account={{ choice, onPick: session.pickAccount }} onChange={setSettings} />,
    [settings, orderVenue, route.capabilities, mock, nxtNotTraded, choice, session.pickAccount, setSettings],
  );
  const bandFunds = useMemo(
    () => <BuyableChip account={accountRef} accountText={accountText} balance={data.balance} orderable={data.orderable} funding={funding} credit={data.credit} buyableProblem={data.buyableProblem} view={holdingView} />,
    [accountRef, accountText, data.balance, data.orderable, funding, data.credit, data.buyableProblem, holdingView],
  );
  const accountTabs = useMemo(
    () => <AccountTabs windowId={id} symbolCode={code} openOrders={data.openOrders} balance={data.balance} funding={funding} holding={holding} executions={data.executions} writable={canOrder} cancelDisabledTitle={replayLocked ? REPLAY_LOCKED_TEXT : undefined} onCancel={commands.cancelOne} panel={accountPanel} onPanelChange={onAccountPanelChange} />,
    [id, code, data.openOrders, data.balance, funding, holding, data.executions, canOrder, replayLocked, commands.cancelOne, accountPanel, onAccountPanelChange],
  );
  const shownLadder = body.kind === "past" || body.kind === "live";

  const resolvedLadderDensity = useLadderDensity();
  const rowHeightPx = ladderRowHeightPx(resolvedLadderDensity);

  return (
    <div className="od" data-testid="order-window" data-symbol={code} data-venue={orderVenue} data-quote-venue={market.venue} data-writable={canOrder ? "" : undefined} data-replay-locked={replayLocked ? "" : undefined} data-rate-hidden={settings.rate ? undefined : ""} data-ladder-density={resolvedLadderDensity} data-replay={replay.kind === "live" ? undefined : replay.kind}>
      <WindowHeadSlot windowId={id} slot="tools">{settingsPopover}</WindowHeadSlot>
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
        symbolInfo={symbolInfo ?? null}
        choice={choice}
        onPick={session.pickAccount}
        maskAccount={settings.maskAccount}
        quantityNow={quantityNowOf(data.balance, code)}
        holding={holding}
        mock={mock}
        sellOrdered={sellOrdered}
        profitUnit={profitUnit}
        onProfitUnit={toggleProfitUnit}
        onFillQuantity={changeInput}
        holdingView={holdingView}
        funds={bandFunds}
      />
      {replayLocked ? (
        <ReplayLockRow playing={replayPlaying} onExit={exitReplay} trailing={accountTabs} />
      ) : (
        <QuantityRow
          input={shownInput}
          mode={settings.presetMode}
          buyRatio={buyRatioActive}
          amountPresets={settings.amountPresets}
          amountPick={amountPick === null ? null : amountPick.man}
          referencePrice={quantityReference.price}
          closeBasis={quantityReference.closeBasis}
          hoveredPrice={hoveredPrice}
          buying={data.capacity.buying}
          checkPriced={session.checkPriced}
          sellableRemaining={data.capacity.sellableQuantity}
          hasHolding={hasHolding}
          onMode={changePresetMode}
          onInput={changeInput}
          onBuyRatio={setBuyRatio}
          onAmountPick={pickAmount}
          trailing={accountTabs}
        />
      )}
      <div className="bk-ladder od-ladder-wrap" data-orders-stale={data.problem?.ordersStale ? "" : undefined} data-state={shownLadder ? undefined : ""}>
        {body.kind === "replayNone" ? (
          <ReplayNoneEmpty replay={body.replay} actions={replayActions} />
        ) : body.kind === "past" || body.kind === "live" ? (
          <OrderLadder windowId={id} sessionScope={`${code}:${market.venue}`} lastPrice={replay.kind === "live" ? feed.lastPrice : null} lastPriceAt={replay.kind === "live" ? feed.lastPriceAt : null} rows={body.ladder.rows} previousClose={body.ladder.previousClose} groups={data.groups} stops={data.stopGroups} replayGroups={body.kind === "past" ? ladderOrders.groups : null} replayGhosts={body.kind === "past" ? ladderOrders.ghosts : null} writable={writable} replayLocked={replayLocked} onReplayBlocked={commands.notifyReplayLocked} replaying={replayViewingPast} previewQuantity={quantity} buyRatio={buyRatioActive} buying={data.capacity.buying} checkPriced={session.checkPriced} hover={hover} hoveredPrice={hoveredPrice} averagePrice={averagePrice} averageLabel={replayViewingPast ? "당시 평단가" : "평단가"} fills={body.kind === "past" ? replayFills.fills : null} dayPrices={body.ladder.dayPrices} limits={body.ladder.limits} divider={settings.divider} rateShown={settings.rate} rowHeightPx={rowHeightPx} ladder={ladder} drag={drag} expectedPrice={body.ladder.expectedPrice} viState={expected.viState} auctionState={expected.auctionState} rowSlots={body.ladder.rowSlots} actions={ladderActions} onPriceClick={body.ladder.onPriceClick} onPriceMenu={priceMenu.onPriceMenu} alertPrices={replayViewingPast ? undefined : alertPrices} onStopNear={setStopNear} />
        ) : body.failed ? (
          <ErrorState message="호가를 불러오지 못했습니다" retry={body.retry} />
        ) : (
          <EmptyState kind="waiting" title="호가를 기다리는 중입니다" />
        )}
        {priceMenu.request !== null && (
          <LadderPriceMenu key={priceMenu.request.seq} code={code} name={symbolInfo?.name ?? code} request={priceMenu.request} last={feed.lastPrice} onClose={priceMenu.close}>
            <SignalPane
              price={priceMenu.request.price}
              last={feed.lastPrice}
              krxLast={krxLast}
              rule={market.tickRule}
              bounds={market.bounds}
              info={symbolInfo}
              session={session}
              input={entryInput}
              mode={settings.presetMode}
              buyRatio={buyRatioActive}
              amountPresets={settings.amountPresets}
              amountPick={amountPick === null ? null : amountPick.man}
              onMode={changePresetMode}
              onInput={changeInput}
              onBuyRatio={setBuyRatio}
              onAmountPick={pickAmount}
              onPlace={(side, reach) => {
                commands.placeOnReach(side, reach);
                priceMenu.close();
              }}
            />
          </LadderPriceMenu>
        )}
        <UnresolvedOrders accountRef={accountRef} />
      </div>
      <OrderFooter
        footer={footer}
        afterHours={afterHoursFooter}
        groups={data.groups}
        stops={data.stopGroups}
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
    />
  );
}

export function OrderWindow({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  const infoPager = useInfoPager();
  const keyMissing = useOrderKeyMissing();
  if (code === null || isIndexCode(code)) {
    return <StockSymbolGate id={id} code={code} testId="order-symbol-name" />;
  }
  const block = keyMissing ? "key_missing" : ordersRuntime() === null ? "orders_off" : null;
  return (
    <PriceLinkScope windowId={id} code={code}>
      {block === null ? <OrderStockWindow id={id} code={code} infoPager={infoPager} /> : <KeylessOrderWindow id={id} code={code} infoPager={infoPager} block={block} />}
    </PriceLinkScope>
  );
}
