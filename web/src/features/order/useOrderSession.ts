import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { orderEntryKey } from "../../layout/windows/orderEntries";
import { useQuoteLateSecs } from "../../feed/quoteLag";
import { useStableCallback } from "../../lib/useStableCallback";
import { useLayoutStore } from "../../stores/layout";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import type { ReplayView } from "../book-replay/replay";
import { exitOrderLock, isOrderLockedNow } from "../book-replay/useBookReplay";
import type { BookFeed } from "../book/useBookFeed";
import { useShownRejection } from "../market-window/feedStatus";
import { basePrice, type LadderQuotes } from "../market-window/ladder";
import type { LadderBounds } from "../market-window/ladderMarket";
import { spendableCash } from "./spendableCash";
import { atLivePrice, holdingOf, holdingsForFunding } from "./holdingSummary";
import { FALLBACK_NOTICE, namedAccountText, type OrderAccountChoice } from "./orderAccount";
import type { OrderConfirmRequest } from "./OrderConfirm";
import { type CheckPricedOrder, checkOrder, type OrderCheck, type OrderEntry, type OrderQuotes } from "./orderCheck";
import { checkContextOf, createOrderCommands, type OrderCommandContext, type OrderCommands } from "./orderCommand";
import type { BuyRatioPercent } from "./orderRules";
import type { OrderStatusBarProps } from "./OrderStatusBar";
import { pendingWrites } from "./pendingWrites";
import { type OrderStatus, REPLAY_LOCKED_TEXT, statusOfReplayLocked } from "./statusText";
import { useEngineHold, useEngineRoute } from "./UnresolvedOrders";
import { type AccountBalanceState, useAccountBalance } from "./useAccountBalance";
import { serverNow, useMarketSessionSeconds, useServerClock } from "../../api/serverClock";
import { tradingCalendarNow, useTradingCalendar } from "../../stores/tradingCalendar";
import { useLiveGate } from "../workspace/windowVisibility";
import { regularOrderBlock } from "./regularOrderBlock";
import { isNewOrderBlockText, useNewOrderBlock } from "./useNewOrderBlock";
import { usePickableOrderAccount } from "./useOrderAccount";
import { type OrderAccess, type OrderBoardData, sellOrderedOf, useOrderAccess, useOrderData, useOrderFunding } from "./useOrderData";
import { type OrderRoute, useOrderRoute } from "./useOrderRoute";
import { stopLimitGateNow } from "./useStopLimitGate";
import { type OrderWrites, useOrderWrites } from "./useOrderWrites";

export interface OrderSessionAccount {
  readonly choice: OrderAccountChoice;
  readonly pickAccount: (accountRef: string) => void;
  readonly route: OrderRoute;
  readonly access: OrderAccess;
  readonly funding: OrderFunding;
  readonly balance: AccountBalanceState;
  readonly writes: OrderWrites;
  readonly exitReplay: () => void;
}

export interface OrderSessionMarket {
  readonly feed: Pick<BookFeed, "lastPrice" | "previousClose" | "receiving" | "rejected">;
  readonly lastPriceNow?: () => number | null;
  readonly krxLastNow?: () => number | null;
  readonly liveQuotes: LadderQuotes | null;
  readonly bounds: LadderBounds;
  readonly replayLocked: boolean;
  readonly symbolInfo: SymbolInfo | undefined;
  readonly replay: ReplayView;
  readonly replayEnabled: boolean;
  readonly closingNote: string | null;
  readonly feedClosed: boolean;
}

export interface SessionEntry {
  readonly quantity: number;
  readonly buyRatio?: BuyRatioPercent | null;
  readonly onBuyRatioSpent?: () => void;
}

export interface BoundOrderCommands extends OrderCommands {
  readonly confirm: OrderConfirmRequest | null;
  readonly clearConfirm: () => void;
}

export interface OrderSession extends Omit<OrderSessionAccount, "writes"> {
  readonly accountRef: string | null;
  readonly accountText: string;
  readonly data: OrderBoardData;
  readonly referencePrice: number | null;
  readonly nxtNotTraded: boolean;
  readonly quotes: OrderQuotes;
  readonly check: (entry: OrderEntry) => OrderCheck;
  readonly checkPriced: CheckPricedOrder;
  readonly holding: TradingHolding | null;
  readonly sellOrdered: number;
  readonly writable: boolean;
  readonly canOrder: boolean;
  readonly sessionBlock: string | null;
  readonly commands: BoundOrderCommands;
  readonly statusBar: OrderStatusBarProps;
  readonly say: (status: OrderStatus) => void;
}

export function useOrderSessionAccount(id: WindowId, code: SymbolCode): OrderSessionAccount {
  const { choice, pick } = usePickableOrderAccount();
  const accountRef = choice.current?.ref ?? null;
  const route = useOrderRoute(choice);
  const access = useOrderAccess(choice);
  const funding = useOrderFunding(accountRef);
  const balance = useAccountBalance(accountRef, access.open, funding);
  const symbolName = useSymbolInfo(code).data?.name ?? null;
  const exitReplay = useStableCallback(() => exitOrderLock(code, id));
  const writes = useOrderWrites(
    choice.current,
    code,
    route.venue,
    id,
    {
      isBlocked: () => isOrderLockedNow(code, id),
      onBlocked: () => statusOfReplayLocked(exitReplay),
    },
    symbolName,
  );
  return { choice, pickAccount: pick, route, access, funding, balance, writes, exitReplay };
}

export const referencePriceOf = (feed: OrderSessionMarket["feed"], liveQuotes: LadderQuotes | null): number | null =>
  feed.lastPrice ?? feed.previousClose ?? (liveQuotes === null ? null : basePrice(liveQuotes) ?? liveQuotes.asks[0]?.price ?? null);

const NO_ORDER_TEXT = "지금은 주문할 수 없습니다";

const serverSecondNow = (): number => Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);

const keepBuyRatio = (): void => {};

export function useOrderSession(
  account: OrderSessionAccount,
  { id, code, market, entry }: { readonly id: WindowId; readonly code: SymbolCode; readonly market: OrderSessionMarket; readonly entry: SessionEntry },
): OrderSession {
  const { choice, route, access, funding, balance, writes, exitReplay } = account;
  const { feed, replayLocked, symbolInfo } = market;
  const settings = useOrderSettings();
  const rememberEntry = useUiStore((s) => s.rememberOrderEntry);
  const entryKey = useLayoutStore((s) => orderEntryKey(s.layout.id, id, code));
  const accountRef = choice.current?.ref ?? null;
  const accountText = namedAccountText(choice);
  const nxtNotTraded = route.venue === "nxt" && symbolInfo?.nxtEnabled === false;
  const referencePrice = referencePriceOf(feed, market.liveQuotes);
  const data = useOrderData(accountRef, code, access.open, referencePrice, balance, route.capabilities.credit, funding);
  const { capacity } = data;
  const ask1 = market.liveQuotes?.asks[0]?.price ?? null;
  const bid1 = market.liveQuotes?.bids[0]?.price ?? null;
  const upperLimit = market.bounds.upper;
  const quotes = useMemo<OrderQuotes>(() => ({ ask1, bid1, upperLimit, referencePrice }), [ask1, bid1, upperLimit, referencePrice]);
  const check = useCallback((order: OrderEntry) => checkOrder(order, checkContextOf({ capacity, nxtNotTraded, quotes })), [capacity, nxtNotTraded, quotes]);
  const checkPriced = useCallback<CheckPricedOrder>((order) => checkOrder(order, checkContextOf({ capacity, nxtNotTraded })), [capacity, nxtNotTraded]);
  const newOrderBlock = useNewOrderBlock(id, code, !feed.receiving);

  const fellBack = choice.fallback !== "none";
  useEffect(() => {
    if (fellBack) writes.say({ tone: "info", text: FALLBACK_NOTICE, fades: true });
  }, [fellBack]);
  const forgetSaved = choice.fallback === "forgetSaved";
  useEffect(() => {
    if (!forgetSaved) return;
    const { prefs, setOrderSettings } = useUiStore.getState();
    setOrderSettings({ ...prefs.orderSettings, account: null });
  }, [forgetSaved]);
  const routeNotice = route.notice;
  useEffect(() => {
    if (routeNotice !== null) writes.say({ tone: "info", text: routeNotice, fades: true });
  }, [routeNotice]);
  const statusText = writes.status?.text;
  const dismiss = writes.dismiss;
  useEffect(() => {
    if (!replayLocked && statusText === REPLAY_LOCKED_TEXT) dismiss();
  }, [replayLocked, statusText, dismiss]);
  useEffect(() => {
    if (newOrderBlock === null && isNewOrderBlockText(statusText)) dismiss();
  }, [newOrderBlock, statusText, dismiss]);

  const activeHoldings = holdingsForFunding(data.balance, funding);
  const holding = useMemo(() => atLivePrice(holdingOf(activeHoldings, code), feed.lastPrice), [activeHoldings, code, feed.lastPrice]);
  const engineChecks = useEngineRoute(accountRef);
  const engineHold = useEngineHold(accountRef);
  const writable = access.open && (engineChecks || (!data.blocked && writes.status?.unknown !== true));
  const canOrder = writable && !replayLocked;
  const calendar = useTradingCalendar();
  const now = useMarketSessionSeconds(useLiveGate(), false);
  const sessionBlock = writable ? regularOrderBlock(now, symbolInfo, calendar) : access.reason ?? NO_ORDER_TEXT;

  const commands = useBoundCommands(
    {
      code,
      symbolInfo,
      currentAccount: choice.current,
      accountText,
      orderVenue: route.venue,
      capabilities: route.capabilities,
      funding,
      mock: route.mock,
      nxtNotTraded,
      replayLocked,
      newOrderBlock,
      quantity: entry.quantity,
      buyRatio: entry.buyRatio ?? null,
      keepLastEntry: settings.keepLastEntry,
      capacity,
      quotes,
      groups: data.groups,
      stopGroups: data.stopGroups,
      openOrdersListedAt: data.openOrdersListedAt,
      openOrders: data.openOrders,
      confirmOrders: settings.confirmOrders,
    },
    writes,
    {
      rememberEntry: (quantity, usedAt) => rememberEntry(entryKey, { quantity, usedAt }),
      clearBuyRatio: entry.onBuyRatioSpent ?? keepBuyRatio,
      disableBookReplay: exitReplay,
      isReplayLockedNow: () => isOrderLockedNow(code, id),
      lastPriceNow: market.lastPriceNow ?? (() => feed.lastPrice),
      krxLastNow: market.krxLastNow ?? (() => null),
    },
  );

  const sellOrdered = sellOrderedOf(data, code, funding === "credit");
  const rejection = useShownRejection(feed.rejected, market.feedClosed);
  const lateSecs = useQuoteLateSecs(code);
  const statusBar: OrderStatusBarProps = {
    status: writes.status,
    queued: writes.queued,
    blocked: engineChecks ? engineHold : data.blocked,
    engineChecks,
    dataProblem: data.problem,
    rejection,
    lateSecs,
    replay: market.replayEnabled ? market.replay : null,
    closingNote: market.closingNote,
    onUndo: commands.cancelOne,
    onReconcile: writes.reconcile,
    onDismiss: writes.dismiss,
  };

  return {
    choice,
    pickAccount: account.pickAccount,
    route,
    access,
    funding,
    balance,
    exitReplay,
    accountRef,
    accountText,
    data,
    referencePrice,
    nxtNotTraded,
    quotes,
    check,
    checkPriced,
    holding,
    sellOrdered,
    writable,
    canOrder,
    sessionBlock,
    commands,
    statusBar,
    say: writes.say,
  };
}

interface CommandCallbacks {
  readonly rememberEntry: (quantity: number, usedAt: number) => void;
  readonly clearBuyRatio: () => void;
  readonly disableBookReplay: () => void;
  readonly isReplayLockedNow: () => boolean;
  readonly lastPriceNow: () => number | null;
  readonly krxLastNow: () => number | null;
}

function useBoundCommands(context: OrderCommandContext, writes: OrderWrites, callbacks: CommandCallbacks): BoundOrderCommands {
  const [confirm, setConfirm] = useState<OrderConfirmRequest | null>(null);
  const latest = useRef({ context, writes, callbacks });
  latest.current = { context, writes, callbacks };

  const commands = useMemo(
    () =>
      createOrderCommands(() => latest.current.context, {
        place: (request) => latest.current.writes.place(request),
        modifyAll: (orders, price, stopPrice) => latest.current.writes.modifyAll(orders, price, stopPrice),
        amendAll: (batch) => latest.current.writes.amendAll(batch),
        cancelOne: (orderNo, afterHours) => latest.current.writes.cancelOne(orderNo, afterHours),
        cancelPrices: (targets) => latest.current.writes.cancelPrices(targets),
        say: (status) => latest.current.writes.say(status),
        setConfirm: (request) => setConfirm(request),
        rememberEntry: (quantity, usedAt) => latest.current.callbacks.rememberEntry(quantity, usedAt),
        clearBuyRatio: () => latest.current.callbacks.clearBuyRatio(),
        disableBookReplay: () => latest.current.callbacks.disableBookReplay(),
        readPending: () => pendingWrites.snapshot(),
        capacityNow: spendableCash.capacityNow,
        nowMs: () => Date.now(),
        regularOrderBlockNow: (symbol) => regularOrderBlock(serverSecondNow(), symbol, tradingCalendarNow()),
        lastPriceNow: () => latest.current.callbacks.lastPriceNow(),
        krxLastNow: () => latest.current.callbacks.krxLastNow(),
        stopGateNow: stopLimitGateNow,
      }, () => latest.current.callbacks.isReplayLockedNow()),
    [],
  );

  const replayLocked = context.replayLocked;
  useEffect(() => {
    if (replayLocked) setConfirm(null);
  }, [replayLocked]);

  const clearConfirm = useCallback(() => setConfirm(null), []);
  return useMemo(() => ({ ...commands, confirm, clearConfirm }), [commands, confirm, clearConfirm]);
}
