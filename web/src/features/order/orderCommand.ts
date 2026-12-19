import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Venue } from "../../api/generated/Venue";
import { useServerCalendarStore } from "../../api/serverMode";
import { formatPrice } from "../../lib/format";
import { tradingHoursForTime } from "../../lib/marketSession";
import { formatShares } from "../market-window/format";
import type { AmendBatch } from "./amendBatch";
import { UNSUPPORTED_TEXT } from "./statusText";
import { afterHoursName, UNSUPPORTED_AFTER_HOURS_TEXT } from "./afterHoursOrder";
import type { OrderConfirmRequest } from "./OrderConfirm";
import { etfOrEtnAfterHoursText, isEtfOrEtnAfterHours, sellQuantityAtPrice } from "./holdingSummary";
import { withDirectionJosa } from "./josa";
import type { CurrentAccount } from "./orderAccount";
import { AMEND_UNSUPPORTED_TEXT, canAmend, priceKindSupported } from "../../orders/order/orderCapabilities";
import { setOrderFunding } from "./orderApi";
import { AFTER_HOURS_CLOSE_ENTRY, checkOrder, FIX_LABEL, type OrderBlock, type OrderCheck, type OrderCheckContext, type OrderEntry, type OrderEntryType, type OrderQuotes } from "./orderCheck";
import {
  amendBuyProblem,
  buyRatioLabel,
  type BuyRatioPercent,
  type Capacity,
  type CashReserveBasis,
  deductBuyingPower,
  type DragOutcome,
  type DragSource,
  needsHighValueConfirm,
  openOrderPriceText,
  orderQuantityForPrice,
  planAmendAll,
  planCancel,
  type PriceGroup,
  type PriceKey,
} from "./orderRules";
import { routeLabel } from "../../layout/windows/orderSettings";
import type { PendingWrite } from "./pendingWrites";
import { CANCEL_REFUSAL, type OrderStatus, statusOfReplayLocked } from "./statusText";
import type { PlaceRequest } from "./useOrderWrites";

export interface OrderCommandContext {
  readonly code: SymbolCode;
  readonly symbolInfo: SymbolInfo | undefined;
  readonly currentAccount: CurrentAccount | null;
  readonly accountText: string;
  readonly orderVenue: Venue;
  readonly capabilities: TradingCapabilities;
  readonly funding?: OrderFunding;
  readonly mock: boolean;
  readonly nxtNotTraded: boolean;
  readonly replayLocked: boolean;
  readonly newOrderBlock?: string | null;
  readonly quantity: number;
  readonly buyRatio?: BuyRatioPercent | null;
  readonly keepLastEntry: boolean;
  readonly capacity: Capacity;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly openOrdersListedAt: number;
  readonly openOrders?: readonly TradingOpenOrder[];
  readonly confirmOrders?: boolean;
}

export interface OrderCommandSink {
  readonly place: (request: PlaceRequest) => void;
  readonly modifyAll: (orders: readonly TradingOpenOrder[], price: number) => void;
  readonly amendAll: (batch: AmendBatch) => void;
  readonly cancelOne: (orderNo: string, afterHours?: AfterHoursSession) => void;
  readonly cancelPrices: (targets: readonly PriceGroup[]) => void;
  readonly say: (status: OrderStatus) => void;
  readonly setConfirm: (request: OrderConfirmRequest) => void;
  readonly rememberEntry: (quantity: number, usedAt: number) => void;
  readonly clearBuyRatio: () => void;
  readonly disableBookReplay: () => void;
  readonly readPending: () => readonly PendingWrite[];
  readonly readExtraCashReserved?: (account: string | null, basis: CashReserveBasis | undefined) => number;
  readonly nowMs: () => number;
}

export interface OrderCommands {
  readonly place: (side: OrderSide, price: number, cappedQuantity?: number) => void;
  readonly placeTyped: (entry: OrderEntry, quotes: OrderQuotes) => void;
  readonly placeAfterHours: (side: OrderSide, request: AfterHoursOrderRequest, cappedQuantity?: number) => void;
  readonly cancelOrders: (orders: readonly TradingOpenOrder[]) => void;
  readonly modifyOrders: (side: OrderSide, price: number, orders: readonly TradingOpenOrder[], to: number) => void;
  readonly amendSide: (side: OrderSide, to: number, only?: ReadonlySet<string>) => void;
  readonly cancelOne: (orderNo: string) => void;
  readonly cancelGroups: (keys: readonly PriceKey[], afterHoursOrders?: readonly TradingOpenOrder[]) => void;
  readonly drop: (source: DragSource, outcome: DragOutcome) => void;
  readonly notifyReplayLocked: () => void;
}

export interface AfterHoursOrderRequest {
  readonly session: AfterHoursSession;
  readonly closePrice: number | null;
  readonly fillsFrom: string | null;
}

export const SCOPE_CHANGED_TEXT = "계좌나 종목이 바뀌어 보내지 않았습니다";
export const NOTHING_TO_AMEND: OrderStatus = { tone: "info", text: "정정할 주문이 없습니다", fades: true };

const routesOf = (orders: readonly TradingOpenOrder[]): string => [...new Set(orders.map((order) => routeLabel(order.venue)))].join("·");
const quantityOf = (orders: readonly TradingOpenOrder[]): number => orders.reduce((sum, order) => sum + order.openQuantity, 0);

export const checkContextOf = (ctx: OrderCommandContext, quotes?: OrderQuotes): OrderCheckContext => ({
  buying: ctx.capacity.buying,
  sellable: ctx.capacity.sellableQuantity,
  nxtNotTraded: ctx.nxtNotTraded,
  quotes,
});

interface Submission {
  readonly entry: OrderEntry;
  readonly contextOf: (ctx: OrderCommandContext) => OrderCheckContext;
  readonly route: string;
  readonly funding: OrderFunding;
  readonly evalPrice: number;
  readonly detail: string;
  readonly usedBuyRatio: boolean;
  readonly resend: (quantity: number) => void;
  readonly request: (latest: OrderCommandContext, check: OrderCheck, confirmHighValue: boolean) => PlaceRequest;
}

interface SizingRequest {
  readonly side: OrderSide;
  readonly orderType: OrderEntryType;
  readonly price: number | null;
  readonly cappedQuantity: number | undefined;
  readonly context: OrderCheckContext;
  readonly resend: (quantity: number) => void;
}

interface Sizing {
  readonly entry: OrderEntry;
  readonly usedBuyRatio: boolean;
  readonly check: OrderCheck;
}

export function createOrderCommands(readContext: () => OrderCommandContext, sink: OrderCommandSink, isReplayLockedNow: () => boolean): OrderCommands {
  const notifyReplayLocked = (): void => {
    sink.say(statusOfReplayLocked(sink.disableBookReplay));
  };

  const guardReplayLock = (action: () => void): void => {
    if (readContext().replayLocked || isReplayLockedNow()) {
      notifyReplayLocked();
      return;
    }
    action();
  };

  const guardNewOrder = (action: () => void): void => {
    guardReplayLock(() => {
      const block = readContext().newOrderBlock ?? null;
      if (block !== null) {
        sink.say({ tone: "error", text: block });
        return;
      }
      action();
    });
  };

  const confirmContext = (ctx: OrderCommandContext, route: string | null) => ({
    name: ctx.symbolInfo?.name ?? ctx.code,
    code: ctx.code,
    account: ctx.accountText,
    route,
    mock: ctx.mock,
  });

  const ask = (ctx: OrderCommandContext, request: Omit<OrderConfirmRequest, "name" | "code" | "account" | "mock" | "route"> & { readonly route: string | null; readonly name?: string; readonly code?: string }) => {
    const { route, run, ...shown } = request;
    sink.setConfirm({
      ...confirmContext(ctx, route),
      ...shown,
      run: () => {
        const latest = readContext();
        if (latest.currentAccount?.ref !== ctx.currentAccount?.ref || latest.code !== ctx.code) {
          sink.say({ tone: "error", text: SCOPE_CHANGED_TEXT });
          return;
        }
        run();
      },
    });
  };

  const liveCapacity = (ctx: OrderCommandContext): Capacity => {
    const extra = sink.readExtraCashReserved?.(ctx.currentAccount?.ref ?? null, ctx.capacity.cashReserveBasis) ?? 0;
    if (!(extra > 0)) return ctx.capacity;
    return {
      ...ctx.capacity,
      buying: deductBuyingPower(ctx.capacity.buying, extra),
      ...(ctx.capacity.cashBuying === undefined ? {} : { cashBuying: deductBuyingPower(ctx.capacity.cashBuying, extra) }),
    };
  };

  const liveCheckContext = (ctx: OrderCommandContext, quotes?: OrderQuotes): OrderCheckContext => {
    const capacity = liveCapacity(ctx);
    return { buying: capacity.buying, sellable: capacity.sellableQuantity, nxtNotTraded: ctx.nxtNotTraded, quotes };
  };

  const refuse = (ctx: OrderCommandContext, block: OrderBlock, resend: (quantity: number) => void) => {
    const fix = block.fix;
    const accountRef = ctx.currentAccount?.ref ?? null;
    const action = fix === null || fix.kind === "route_sor"
      ? undefined
      : fix.kind === "fit_quantity"
        ? { label: `${withDirectionJosa(fix.quantity)} 보내기`, run: () => resend(fix.quantity) }
        : { label: FIX_LABEL[fix.kind], run: () => void setOrderFunding(fix.kind === "funding_cash" ? "cash" : "cash_margin", accountRef) };
    sink.say({ tone: "error", text: block.text, action });
  };

  const submit = (ctx: OrderCommandContext, submission: Submission) => {
    const { entry, evalPrice } = submission;
    const send = (confirmHighValue: boolean) => {
      guardNewOrder(() => {
        const latest = readContext();
        const latestCheck = checkOrder(entry, submission.contextOf(latest));
        if (latestCheck.block !== null) {
          refuse(latest, latestCheck.block, submission.resend);
          return;
        }
        sink.place(submission.request(latest, latestCheck, confirmHighValue));
        if (submission.usedBuyRatio) sink.clearBuyRatio();
        else if (latest.keepLastEntry) sink.rememberEntry(entry.quantity, sink.nowMs());
      });
    };
    const highValue = evalPrice > 0 && needsHighValueConfirm(evalPrice, entry.quantity);
    if (highValue || ctx.confirmOrders) {
      ask(ctx, {
        route: submission.route,
        side: entry.side,
        credit: submission.funding === "credit",
        verb: "주문",
        detail: submission.detail,
        amount: evalPrice > 0 ? evalPrice * entry.quantity : null,
        count: 1,
        highValue,
        run: () => send(highValue),
      });
    } else {
      send(false);
    }
  };

  const sizeOrder = (ctx: OrderCommandContext, { side, orderType, price, cappedQuantity, context, resend }: SizingRequest): Sizing | null => {
    const activeBuyRatio = cappedQuantity === undefined && side === "buy" ? (ctx.buyRatio ?? null) : null;
    const dynamicBuyRatio = activeBuyRatio !== null && context.buying !== null;
    const quantity = cappedQuantity ?? orderQuantityForPrice(side, price ?? 0, ctx.quantity, context.buying, activeBuyRatio);
    const entry: OrderEntry = { side, orderType, price, quantity };
    if (dynamicBuyRatio && quantity === 0) {
      const block = checkOrder({ ...entry, quantity: 1 }, context).block;
      sink.say({ tone: "error", text: block?.text ?? `${buyRatioLabel(activeBuyRatio)} 계산 결과가 1주 미만입니다` });
      return null;
    }
    const check = checkOrder(entry, context);
    if (check.block !== null) {
      refuse(ctx, check.block, resend);
      return null;
    }
    return { entry, usedBuyRatio: dynamicBuyRatio, check };
  };

  const place = (side: OrderSide, price: number, cappedQuantity?: number) => {
    guardNewOrder(() => {
      const ctx = readContext();
      const nowSec = Math.floor(sink.nowMs() / 1000);
      const hours = tradingHoursForTime(nowSec, useServerCalendarStore.getState().tradingHours);
      if (isEtfOrEtnAfterHours(nowSec, ctx.symbolInfo ?? null, hours)) {
        sink.say({ tone: "error", text: etfOrEtnAfterHoursText(hours) });
        return;
      }
      const resend = (quantity: number) => place(side, price, quantity);
      const sized = sizeOrder(ctx, { side, orderType: "limit", price, cappedQuantity, context: liveCheckContext(ctx), resend });
      if (sized === null) return;
      const { quantity } = sized.entry;
      const funding = ctx.funding ?? "cash";
      submit(ctx, {
        entry: sized.entry,
        contextOf: (latest) => liveCheckContext(latest),
        route: routeLabel(ctx.orderVenue),
        funding,
        evalPrice: price,
        detail: `${formatShares(quantity)} · ${formatPrice(price, false)}원`,
        usedBuyRatio: sized.usedBuyRatio,
        resend,
        request: (latest, check, confirmHighValue) => {
          const listedWhenIn = side === "sell" ? sellQuantityAtPrice(latest.groups, sink.readPending(), latest.code, price, latest.openOrdersListedAt) + quantity : 0;
          return { side, price, quantity, confirmHighValue, margin: check.margin, listedWhenIn, funding };
        },
      });
    });
  };

  const modifyOrders = (side: OrderSide, price: number, orders: readonly TradingOpenOrder[], to: number) => {
    guardNewOrder(() => {
      const ctx = readContext();
      if (!canAmend(ctx.capabilities)) {
        sink.say({ tone: "error", text: AMEND_UNSUPPORTED_TEXT });
        return;
      }
      const totalOpen = orders.reduce((sum, order) => sum + order.openQuantity, 0);
      const problem = side === "buy" ? amendBuyProblem(orders, to, liveCapacity(ctx)) : null;
      if (problem) {
        sink.say({ tone: "error", text: problem });
        return;
      }
      const run = () => {
        guardNewOrder(() => {
          sink.modifyAll(orders, to);
        });
      };
      const highValue = orders.some((order) => needsHighValueConfirm(to, order.openQuantity));
      if (highValue || ctx.confirmOrders) {
        ask(ctx, {
          route: routesOf(orders),
          side,
          credit: orders.length > 0 && orders.every((order) => order.credit),
          verb: "정정",
          detail: `${formatPrice(price, false)}원 → ${formatPrice(to, false)}원`,
          amount: to * totalOpen,
          count: orders.length,
          highValue,
          run,
        });
      } else {
        run();
      }
    });
  };

  const amendSide = (side: OrderSide, to: number, only?: ReadonlySet<string>) => {
    guardNewOrder(() => {
      const ctx = readContext();
      if (!canAmend(ctx.capabilities)) {
        sink.say({ tone: "error", text: AMEND_UNSUPPORTED_TEXT });
        return;
      }
      const plan = planAmendAll(ctx.groups, sink.readPending(), ctx.code, side, to, only);
      if (plan.kind === "empty") {
        sink.say(NOTHING_TO_AMEND);
        return;
      }
      const { orders } = plan;
      const problem = side === "buy" ? amendBuyProblem(orders, to, liveCapacity(ctx)) : null;
      if (problem) {
        sink.say({ tone: "error", text: problem });
        return;
      }
      const run = () => {
        guardNewOrder(() => sink.amendAll({ side, price: to, orders, retry: (orderNos) => amendSide(side, to, orderNos) }));
      };
      const highValue = orders.some((order) => needsHighValueConfirm(to, order.openQuantity));
      if (highValue || ctx.confirmOrders) {
        const quantity = quantityOf(orders);
        ask(ctx, {
          route: routesOf(orders),
          side,
          credit: orders.length > 0 && orders.every((order) => order.credit),
          verb: "정정",
          detail: `${orders.length}건 · ${formatShares(quantity)} → ${formatPrice(to, false)}원`,
          amount: to * quantity,
          count: orders.length,
          highValue,
          run,
        });
      } else {
        run();
      }
    });
  };

  const sendCancelGroups = (keys: readonly PriceKey[]) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const plan = planCancel(ctx.groups, sink.readPending(), ctx.code, keys);
      if (plan.kind === "ready") sink.cancelPrices(plan.targets);
      else sink.say(CANCEL_REFUSAL[plan.kind]);
    });
  };

  const cancelGroups = (keys: readonly PriceKey[], afterHoursOrders: readonly TradingOpenOrder[] = []) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const plan = planCancel(ctx.groups, sink.readPending(), ctx.code, keys);
      const sendAll = () => {
        if (plan.kind === "ready" || afterHoursOrders.length === 0) sendCancelGroups(keys);
        if (afterHoursOrders.length > 0) guardReplayLock(() => afterHoursOrders.forEach((order) => sink.cancelOne(order.orderNo, order.afterHours)));
      };
      if (!ctx.confirmOrders || (plan.kind !== "ready" && afterHoursOrders.length === 0)) {
        sendAll();
        return;
      }
      const targets = plan.kind === "ready" ? plan.targets : [];
      const orders = [...targets.flatMap((group) => group.orders), ...afterHoursOrders];
      const sides = [...new Set([...targets.map((group) => group.side), ...afterHoursOrders.map((order) => order.side)])];
      const prices = [...new Set(targets.map((group) => group.price))];
      const sending = plan.kind === "ready" ? plan.sendingQuantity : 0;
      ask(ctx, {
        route: null,
        side: sides.length === 1 ? sides[0]! : null,
        verb: "취소",
        detail: [`${(plan.kind === "ready" ? plan.orderCount : 0) + afterHoursOrders.length}건`, formatShares(quantityOf(orders) + sending), ...(prices.length === 1 && afterHoursOrders.length === 0 ? [`${formatPrice(prices[0]!, false)}원`] : [])].join(" · "),
        amount: null,
        count: (plan.kind === "ready" ? plan.orderCount : 0) + afterHoursOrders.length,
        highValue: false,
        run: sendAll,
      });
    });
  };

  const knownOrder = (ctx: OrderCommandContext, orderNo: string): TradingOpenOrder | undefined =>
    ctx.openOrders?.find((order) => order.orderNo === orderNo)
    ?? [...ctx.groups.values()].flatMap((group) => group.orders).find((order) => order.orderNo === orderNo)
    ?? sink.readPending().flatMap((write) => (write.kind === "placed" ? [write.order] : [])).find((order) => order.orderNo === orderNo);

  const cancelOne = (orderNo: string) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const order = knownOrder(ctx, orderNo);
      const run = () => guardReplayLock(() => sink.cancelOne(orderNo, order?.afterHours));
      if (!ctx.confirmOrders) {
        run();
        return;
      }
      ask(ctx, {
        ...(order && order.code !== ctx.code ? { name: order.name || order.code, code: order.code } : {}),
        route: null,
        side: order?.side ?? null,
        credit: order?.credit,
        verb: "취소",
        detail: order ? `${formatShares(order.openQuantity)} · ${openOrderPriceText(order)}` : `주문번호 ${orderNo}`,
        amount: null,
        count: 1,
        highValue: false,
        run,
      });
    });
  };

  const drop = (source: DragSource, outcome: DragOutcome) => {
    if (outcome.kind === "abort") return;
    if (outcome.kind === "unsupported") {
      sink.say({ tone: "error", text: UNSUPPORTED_TEXT });
      return;
    }
    guardReplayLock(() => {
      if (source.kind === "chip") {
        if (outcome.kind === "cancel") cancelGroups([source.group]);
        else modifyOrders(source.group.side, source.group.price, source.group.orders, outcome.price);
      } else if (source.kind === "order") {
        if (outcome.kind === "cancel") cancelOne(source.order.orderNo);
        else modifyOrders(source.order.side, source.order.price, [source.order], outcome.price);
      } else if (outcome.kind === "cancel") {
        cancelGroups(source.groups);
      } else {
        amendSide(source.side, outcome.price);
      }
    });
  };

  const placeTyped = (entry: OrderEntry, quotes: OrderQuotes) => {
    guardNewOrder(() => {
      const ctx = readContext();
      const { side, orderType, price, quantity: orderQuantity } = entry;
      const nowSec = Math.floor(sink.nowMs() / 1000);
      const hours = tradingHoursForTime(nowSec, useServerCalendarStore.getState().tradingHours);
      if (isEtfOrEtnAfterHours(nowSec, ctx.symbolInfo ?? null, hours)) {
        sink.say({ tone: "error", text: etfOrEtnAfterHoursText(hours) });
        return;
      }
      if (orderType === AFTER_HOURS_CLOSE_ENTRY || !priceKindSupported(ctx.capabilities, orderType)) {
        sink.say({ tone: "error", text: "이 계좌는 선택한 주문 유형을 지원하지 않습니다" });
        return;
      }
      const resend = (quantity: number) => placeTyped({ ...entry, quantity }, quotes);
      const check = checkOrder(entry, liveCheckContext(ctx, quotes));
      if (check.block !== null) {
        refuse(ctx, check.block, resend);
        return;
      }
      const isLimit = orderType === "limit";
      const displayPrice = isLimit ? price! : (quotes.referencePrice ?? 0);
      const funding = ctx.funding ?? "cash";
      submit(ctx, {
        entry,
        contextOf: (latest) => liveCheckContext(latest, quotes),
        route: routeLabel(ctx.orderVenue),
        funding,
        evalPrice: displayPrice,
        detail: isLimit ? `${formatShares(orderQuantity)} · ${formatPrice(price!, false)}원` : `${formatShares(orderQuantity)} · ${orderType === "market" ? "시장가" : "최유리"}`,
        usedBuyRatio: false,
        resend,
        request: (latest, latestCheck, confirmHighValue) => {
          const listedWhenIn = side === "sell" && isLimit
            ? sellQuantityAtPrice(latest.groups, sink.readPending(), latest.code, price!, latest.openOrdersListedAt) + orderQuantity
            : 0;
          return { side, orderType, price: isLimit ? price! : 0, quantity: orderQuantity, confirmHighValue, margin: latestCheck.margin, listedWhenIn, funding };
        },
      });
    });
  };

  const placeAfterHours = (side: OrderSide, request: AfterHoursOrderRequest, cappedQuantity?: number) => {
    guardNewOrder(() => {
      const ctx = readContext();
      if (!priceKindSupported(ctx.capabilities, AFTER_HOURS_CLOSE_ENTRY)) {
        sink.say({ tone: "error", text: UNSUPPORTED_AFTER_HOURS_TEXT });
        return;
      }
      const { session, closePrice, fillsFrom } = request;
      const resend = (quantity: number) => placeAfterHours(side, request, quantity);
      const contextOf = (latest: OrderCommandContext): OrderCheckContext => ({ ...liveCheckContext(latest), nxtNotTraded: false });
      const sized = sizeOrder(ctx, { side, orderType: AFTER_HOURS_CLOSE_ENTRY, price: closePrice, cappedQuantity, context: contextOf(ctx), resend });
      if (sized === null) return;
      const { quantity } = sized.entry;
      const funding = ctx.funding ?? "cash";
      const placement = { session, closePrice, fillsFrom, routeNote: ctx.orderVenue === "krx" ? null : `${routeLabel(ctx.orderVenue)} 설정이어도 KRX로 보냄` };
      const evalPrice = sized.check.evaluationPrice;
      submit(ctx, {
        entry: sized.entry,
        contextOf,
        route: "KRX",
        funding,
        evalPrice,
        detail: `${formatShares(quantity)} · ${afterHoursName(session)} 종가 ${formatPrice(evalPrice, false)}원`,
        usedBuyRatio: sized.usedBuyRatio,
        resend,
        request: (_latest, check, confirmHighValue) => ({ side, price: 0, quantity, afterHours: placement, confirmHighValue, margin: check.margin, listedWhenIn: 0, funding }),
      });
    });
  };

  const cancelOrders = (orders: readonly TradingOpenOrder[]) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const run = () => guardReplayLock(() => orders.forEach((order) => sink.cancelOne(order.orderNo, order.afterHours)));
      if (orders.length === 0) {
        sink.say(CANCEL_REFUSAL.empty);
        return;
      }
      if (!ctx.confirmOrders) {
        run();
        return;
      }
      const sides = [...new Set(orders.map((order) => order.side))];
      ask(ctx, {
        route: null,
        side: sides.length === 1 ? sides[0]! : null,
        verb: "취소",
        detail: [`${orders.length}건`, formatShares(quantityOf(orders))].join(" · "),
        amount: null,
        count: orders.length,
        highValue: false,
        run,
      });
    });
  };

  return { place, placeTyped, placeAfterHours, cancelOrders, modifyOrders, amendSide, cancelOne, cancelGroups, drop, notifyReplayLocked };
}
