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
import type { PriceBounds, TickRule } from "../../lib/tick";
import { formatShares } from "../market-window/format";
import type { AmendBatch } from "./amendBatch";
import { UNSUPPORTED_TEXT } from "./statusText";
import { afterHoursName, UNSUPPORTED_AFTER_HOURS_TEXT } from "./afterHoursOrder";
import type { OrderConfirmRequest } from "./OrderConfirm";
import { etfOrEtnAfterHoursText, isEtfOrEtnAfterHours, sellQuantityAtPrice } from "./holdingSummary";
import type { CurrentAccount } from "./orderAccount";
import { AMEND_UNSUPPORTED_TEXT, canAmend, priceKindSupported } from "../../orders/order/orderCapabilities";
import { setOrderFunding } from "./orderApi";
import { AFTER_HOURS_CLOSE_ENTRY, checkOrder, FIX_LABEL, type OrderBlock, type OrderCheck, type OrderCheckContext, type OrderEntry, type OrderEntryType, type OrderQuotes } from "./orderCheck";
import {
  amendBuyProblem,
  bookPriceOf,
  buyRatioLabel,
  type BuyRatioPercent,
  type Capacity,
  type DragOutcome,
  type DragSource,
  isAfterHoursOrder,
  isStopOrder,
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
import { limitPriceOf, type Reach, reachOf, type ReachOrder, requiredReach, slackLimit, slackTenthsOf, stopBlock, type StopLimitGate, stopWord, UNKNOWN_LAST_PRICE_TEXT } from "./priceReach";
import { CANCEL_REFUSAL, type OrderStatus, statusOfReplayLocked } from "./statusText";
import type { PlaceRequest } from "./useOrderWrites";
import { toward } from "../../lib/josa";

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
  readonly quotes?: OrderQuotes;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly stopGroups: ReadonlyMap<string, PriceGroup>;
  readonly openOrdersListedAt: number;
  readonly openOrders?: readonly TradingOpenOrder[];
  readonly confirmOrders?: boolean;
}

export interface OrderCommandSink {
  readonly place: (request: PlaceRequest) => void;
  readonly modifyAll: (orders: readonly TradingOpenOrder[], price: number, stopPrice?: number) => void;
  readonly amendAll: (batch: AmendBatch) => void;
  readonly cancelOne: (orderNo: string, afterHours?: AfterHoursSession) => void;
  readonly cancelPrices: (targets: readonly PriceGroup[]) => void;
  readonly say: (status: OrderStatus) => void;
  readonly setConfirm: (request: OrderConfirmRequest) => void;
  readonly rememberEntry: (quantity: number, usedAt: number) => void;
  readonly clearBuyRatio: () => void;
  readonly disableBookReplay: () => void;
  readonly readPending: () => readonly PendingWrite[];
  readonly capacityNow: (capacity: Capacity) => Capacity;
  readonly nowMs: () => number;
  readonly lastPriceNow: () => number | null;
  readonly krxLastNow: () => number | null;
  readonly stopGateNow: (capabilities: TradingCapabilities) => StopLimitGate;
}

export interface OrderCommands {
  readonly place: (side: OrderSide, price: number, cappedQuantity?: number) => void;
  readonly placeOnReach: (side: OrderSide, shown: ReachOrder, cappedQuantity?: number) => void;
  readonly moveOrders: (held: readonly TradingOpenOrder[], to: number, rule: TickRule, bounds: PriceBounds) => void;
  readonly placeTyped: (entry: OrderEntry) => void;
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
export const REACH_PASSED_TEXT = "현재가가 그 가격을 이미 지나 보내지 않았습니다";
export const ORDER_CHANGED_TEXT = "주문이 바뀌어 정정하지 않았습니다";
export const NOTHING_TO_AMEND: OrderStatus = { tone: "info", text: "정정할 주문이 없습니다", fades: true };

const routesOf = (orders: readonly TradingOpenOrder[]): string => [...new Set(orders.map((order) => routeLabel(order.venue)))].join("·");
const quantityOf = (orders: readonly TradingOpenOrder[]): number => orders.reduce((sum, order) => sum + order.openQuantity, 0);

export const checkContextOf = ({ capacity, nxtNotTraded, quotes }: Pick<OrderCommandContext, "capacity" | "nxtNotTraded" | "quotes">): OrderCheckContext => ({
  buying: capacity.buying,
  sellable: capacity.sellableQuantity,
  nxtNotTraded,
  quotes,
});

interface Submission {
  readonly entry: OrderEntry;
  readonly route: string;
  readonly funding: OrderFunding;
  readonly evalPrice: number;
  readonly detail: string;
  readonly usedBuyRatio: boolean;
  readonly watchesStop?: boolean;
  readonly resend: (quantity: number) => void;
  readonly recheck?: (latest: OrderCommandContext) => string | null;
  readonly request: (latest: OrderCommandContext, check: OrderCheck, confirmHighValue: boolean) => PlaceRequest;
}

interface Amendment {
  readonly side: OrderSide;
  readonly price: number;
  readonly stop?: boolean;
  readonly detail: (orders: readonly TradingOpenOrder[]) => string;
  readonly pick: (ctx: OrderCommandContext, confirmed: readonly TradingOpenOrder[] | null) => readonly TradingOpenOrder[] | null;
  readonly send: (orders: readonly TradingOpenOrder[]) => void;
}

interface SizingRequest {
  readonly side: OrderSide;
  readonly orderType: OrderEntryType;
  readonly price: number | null;
  readonly cappedQuantity: number | undefined;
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

  const checkContextNow = (ctx: OrderCommandContext): OrderCheckContext => checkContextOf({ ...ctx, capacity: sink.capacityNow(ctx.capacity) });

  const refuse = (ctx: OrderCommandContext, block: OrderBlock, resend: (quantity: number) => void) => {
    const fix = block.fix;
    const accountRef = ctx.currentAccount?.ref ?? null;
    const action = fix === null || fix.kind === "route_sor"
      ? undefined
      : fix.kind === "fit_quantity"
        ? { label: `${toward(fix.quantity.toLocaleString("ko-KR"))} 보내기`, run: () => resend(fix.quantity) }
        : { label: FIX_LABEL[fix.kind], run: () => void setOrderFunding(fix.kind === "funding_cash" ? "cash" : "cash_margin", accountRef) };
    sink.say({ tone: "error", text: block.text, action });
  };

  const refusedBy = (problem: string | null): boolean => {
    if (problem === null) return false;
    sink.say({ tone: "error", text: problem });
    return true;
  };

  const refusedEtfAfterHours = (ctx: OrderCommandContext): boolean => {
    const nowSec = Math.floor(sink.nowMs() / 1000);
    const hours = tradingHoursForTime(nowSec, useServerCalendarStore.getState().tradingHours);
    return refusedBy(isEtfOrEtnAfterHours(nowSec, ctx.symbolInfo ?? null, hours) ? etfOrEtnAfterHoursText(hours) : null);
  };

  const reachProblem = (ctx: OrderCommandContext, price: number, expected: Reach, stop: boolean): string | null => {
    const last = sink.lastPriceNow();
    if (last === null) return UNKNOWN_LAST_PRICE_TEXT;
    if (reachOf(price, last) !== expected) return REACH_PASSED_TEXT;
    return stop ? stopBlock({ price, last, krxLast: sink.krxLastNow(), gate: sink.stopGateNow(ctx.capabilities) }) : null;
  };

  const knownOrder = (ctx: OrderCommandContext, orderNo: string): TradingOpenOrder | undefined =>
    ctx.openOrders?.find((order) => order.orderNo === orderNo)
    ?? [...ctx.groups.values()].flatMap((group) => group.orders).find((order) => order.orderNo === orderNo)
    ?? sink.readPending().flatMap((write) => (write.kind === "placed" ? [write.order] : [])).find((order) => order.orderNo === orderNo);

  const submit = (ctx: OrderCommandContext, submission: Submission) => {
    const { entry, evalPrice } = submission;
    const send = (confirmHighValue: boolean) => {
      guardNewOrder(() => {
        const latest = readContext();
        if (refusedBy(submission.recheck?.(latest) ?? null)) return;
        const latestCheck = checkOrder(entry, checkContextNow(latest));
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
    if (ctx.confirmOrders) {
      ask(ctx, {
        route: submission.route,
        side: entry.side,
        credit: submission.funding === "credit",
        verb: "주문",
        ...(submission.watchesStop ? { stop: true as const } : {}),
        detail: submission.detail,
        amount: evalPrice > 0 ? evalPrice * entry.quantity : null,
        count: 1,
        highValue,
        run: () => send(highValue),
      });
    } else {
      send(highValue);
    }
  };

  const sizeOrder = (ctx: OrderCommandContext, { side, orderType, price, cappedQuantity, resend }: SizingRequest): Sizing | null => {
    const context = checkContextNow(ctx);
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
      if (refusedEtfAfterHours(ctx)) return;
      const resend = (quantity: number) => place(side, price, quantity);
      const sized = sizeOrder(ctx, { side, orderType: "limit", price, cappedQuantity, resend });
      if (sized === null) return;
      const { quantity } = sized.entry;
      const funding = ctx.funding ?? "cash";
      submit(ctx, {
        entry: sized.entry,
        route: routeLabel(ctx.orderVenue),
        funding,
        evalPrice: price,
        detail: `${formatShares(quantity)} · ${formatPrice(price, false)}원`,
        usedBuyRatio: sized.usedBuyRatio,
        resend,
        request: (latest, check, confirmHighValue) => {
          const listedWhenIn = side === "sell" ? sellQuantityAtPrice(latest.groups, sink.readPending(), latest.code, price, latest.openOrdersListedAt) + quantity : 0;
          return { side, price, quantity, confirmHighValue, requiredAmount: check.requiredAmount, margin: check.margin, listedWhenIn, funding };
        },
      });
    });
  };

  const placeOnReach = (side: OrderSide, shown: ReachOrder, cappedQuantity?: number) => {
    guardNewOrder(() => {
      const ctx = readContext();
      if (refusedEtfAfterHours(ctx)) return;
      const { order } = shown;
      const price = limitPriceOf(order);
      const trigger = order.kind === "stop_limit" ? order.trigger : undefined;
      const recheck = (latest: OrderCommandContext) => reachProblem(latest, trigger ?? price, shown.reach, trigger !== undefined);
      if (refusedBy(recheck(ctx))) return;
      const resend = (quantity: number) => placeOnReach(side, shown, quantity);
      const sized = sizeOrder(ctx, { side, orderType: order.kind, price, cappedQuantity, resend });
      if (sized === null) return;
      const { quantity } = sized.entry;
      const funding = ctx.funding ?? "cash";
      const figures = trigger === undefined ? `${formatPrice(price, false)}원` : `${stopWord(side)} ${formatPrice(trigger, false)}원 → 지정가 ${formatPrice(price, false)}원`;
      submit(ctx, {
        entry: sized.entry,
        route: trigger === undefined ? routeLabel(ctx.orderVenue) : "KRX",
        funding,
        evalPrice: price,
        detail: `${formatShares(quantity)} · ${figures}`,
        usedBuyRatio: sized.usedBuyRatio,
        watchesStop: trigger !== undefined,
        resend,
        recheck,
        request: (latest, check, confirmHighValue) => {
          const book = trigger === undefined ? latest.groups : latest.stopGroups;
          const listedWhenIn = side === "sell" ? sellQuantityAtPrice(book, sink.readPending(), latest.code, trigger ?? price, latest.openOrdersListedAt, trigger !== undefined) + quantity : 0;
          const stop = trigger === undefined ? {} : { orderType: "stop_limit" as const, stopPrice: trigger };
          return { side, price, ...stop, quantity, confirmHighValue, requiredAmount: check.requiredAmount, margin: check.margin, listedWhenIn, funding };
        },
      });
    });
  };

  const unchangedOrder = (ctx: OrderCommandContext, held: TradingOpenOrder): TradingOpenOrder | null => {
    const listed = knownOrder(ctx, held.orderNo);
    return listed !== undefined && listed.price === held.price && listed.stopPrice === held.stopPrice ? listed : null;
  };

  const unchangedOrders = (ctx: OrderCommandContext, held: readonly TradingOpenOrder[]): readonly TradingOpenOrder[] | null => {
    const listed = held.map((order) => unchangedOrder(ctx, order)).filter((order) => order !== null);
    return refusedBy(listed.length === 0 ? ORDER_CHANGED_TEXT : null) ? null : listed;
  };

  const amend = ({ side, price, stop = false, detail, pick, send }: Amendment) => {
    const amendable = (ctx: OrderCommandContext, confirmed: readonly TradingOpenOrder[] | null): readonly TradingOpenOrder[] | null => {
      const orders = pick(ctx, confirmed);
      if (orders === null) return null;
      return refusedBy(side === "buy" ? amendBuyProblem(orders, price, sink.capacityNow(ctx.capacity)) : null) ? null : orders;
    };
    guardNewOrder(() => {
      const ctx = readContext();
      if (refusedBy(canAmend(ctx.capabilities) ? null : AMEND_UNSUPPORTED_TEXT)) return;
      const orders = amendable(ctx, null);
      if (orders === null) return;
      if (!ctx.confirmOrders) {
        send(orders);
        return;
      }
      ask(ctx, {
        route: routesOf(orders),
        side,
        credit: orders.every((order) => order.credit),
        verb: "정정",
        ...(stop ? { stop: true as const } : {}),
        detail: detail(orders),
        amount: price * quantityOf(orders),
        count: orders.length,
        highValue: orders.some((order) => needsHighValueConfirm(price, order.openQuantity)),
        run: () =>
          guardNewOrder(() => {
            const latest = amendable(readContext(), orders);
            if (latest !== null) send(latest);
          }),
      });
    });
  };

  const moveOrders = (held: readonly TradingOpenOrder[], to: number, rule: TickRule, bounds: PriceBounds) => {
    const [first] = held;
    if (first === undefined || to === bookPriceOf(first) || isAfterHoursOrder(first)) return;
    const from = bookPriceOf(first);
    const { side } = first;
    const stop = isStopOrder(first);
    const limitOf = (order: TradingOpenOrder): number => (stop ? slackLimit(side, to, slackTenthsOf(side, from, order.price, rule, bounds), rule, bounds) : to);
    const limits = [...new Set(held.map(limitOf))].sort((a, b) => a - b);
    const price = limits.at(-1)!;
    const moved = `${formatPrice(from, false)}원 → ${formatPrice(to, false)}원`;
    const limitText = limits.map((limit) => `${formatPrice(limit, false)}원`).join("·");
    amend({
      side,
      price,
      stop,
      detail: (orders) => `${orders.length > 1 ? `${orders.length}건 · ${formatShares(quantityOf(orders))} · ` : ""}${stop ? `${stopWord(side)} ${moved} · 지정가 ${limitText}` : moved}`,
      pick: (ctx, confirmed) => {
        const listed = unchangedOrders(ctx, confirmed ?? held);
        return listed === null || refusedBy(reachProblem(ctx, to, requiredReach(stop ? "stop_limit" : "limit", side), stop)) ? null : listed;
      },
      send: (orders) => {
        for (const limit of limits) {
          const sharing = orders.filter((order) => limitOf(order) === limit);
          if (sharing.length > 0) sink.modifyAll(sharing, limit, stop ? to : undefined);
        }
      },
    });
  };

  const modifyOrders = (side: OrderSide, price: number, held: readonly TradingOpenOrder[], to: number) => {
    amend({
      side,
      price: to,
      detail: () => `${formatPrice(price, false)}원 → ${formatPrice(to, false)}원`,
      pick: (ctx, confirmed) => unchangedOrders(ctx, confirmed ?? held),
      send: (orders) => sink.modifyAll(orders, to),
    });
  };

  const amendSide = (side: OrderSide, to: number, only?: ReadonlySet<string>) => {
    amend({
      side,
      price: to,
      detail: (orders) => `${orders.length}건 · ${formatShares(quantityOf(orders))} → ${formatPrice(to, false)}원`,
      pick: (ctx, confirmed) => {
        const wanted = confirmed === null ? only : new Set(confirmed.map((order) => order.orderNo));
        const plan = planAmendAll(ctx.groups, sink.readPending(), ctx.code, side, to, wanted);
        if (plan.kind !== "empty") return plan.orders;
        sink.say(NOTHING_TO_AMEND);
        return null;
      },
      send: (orders) => sink.amendAll({ side, price: to, orders, retry: (orderNos) => amendSide(side, to, orderNos) }),
    });
  };

  const sendCancelGroups = (keys: readonly PriceKey[]) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const plan = planCancel(ctx, sink.readPending(), ctx.code, keys);
      if (plan.kind === "ready") sink.cancelPrices(plan.targets);
      else sink.say(CANCEL_REFUSAL[plan.kind]);
    });
  };

  const cancelGroups = (keys: readonly PriceKey[], afterHoursOrders: readonly TradingOpenOrder[] = []) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const plan = planCancel(ctx, sink.readPending(), ctx.code, keys);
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
      const prices = [...new Set(targets.map((group) => `${group.stop ? `${stopWord(group.side)} ` : ""}${formatPrice(group.price, false)}원`))];
      const sending = plan.kind === "ready" ? plan.sendingQuantity : 0;
      ask(ctx, {
        route: null,
        side: sides.length === 1 ? sides[0]! : null,
        verb: "취소",
        detail: [`${(plan.kind === "ready" ? plan.orderCount : 0) + afterHoursOrders.length}건`, formatShares(quantityOf(orders) + sending), ...(prices.length === 1 && afterHoursOrders.length === 0 ? prices : [])].join(" · "),
        amount: null,
        count: (plan.kind === "ready" ? plan.orderCount : 0) + afterHoursOrders.length,
        highValue: false,
        run: sendAll,
      });
    });
  };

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

  const placeTyped = (entry: OrderEntry) => {
    guardNewOrder(() => {
      const ctx = readContext();
      const { side, orderType, price, quantity: orderQuantity } = entry;
      if (refusedEtfAfterHours(ctx)) return;
      if (orderType === AFTER_HOURS_CLOSE_ENTRY || !priceKindSupported(ctx.capabilities, orderType)) {
        sink.say({ tone: "error", text: "이 계좌는 선택한 주문 유형을 지원하지 않습니다" });
        return;
      }
      const resend = (quantity: number) => placeTyped({ ...entry, quantity });
      const check = checkOrder(entry, checkContextNow(ctx));
      if (check.block !== null) {
        refuse(ctx, check.block, resend);
        return;
      }
      const isLimit = orderType === "limit";
      const funding = ctx.funding ?? "cash";
      submit(ctx, {
        entry,
        route: routeLabel(ctx.orderVenue),
        funding,
        evalPrice: check.evaluationPrice,
        detail: isLimit ? `${formatShares(orderQuantity)} · ${formatPrice(price!, false)}원` : `${formatShares(orderQuantity)} · ${orderType === "market" ? "시장가" : "최유리"}`,
        usedBuyRatio: false,
        resend,
        request: (latest, latestCheck, confirmHighValue) => {
          const listedWhenIn = side === "sell" && isLimit
            ? sellQuantityAtPrice(latest.groups, sink.readPending(), latest.code, price!, latest.openOrdersListedAt) + orderQuantity
            : 0;
          return { side, orderType, price: isLimit ? price! : 0, quantity: orderQuantity, confirmHighValue, requiredAmount: latestCheck.requiredAmount, margin: latestCheck.margin, listedWhenIn, funding };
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
      const sized = sizeOrder(ctx, { side, orderType: AFTER_HOURS_CLOSE_ENTRY, price: closePrice, cappedQuantity, resend });
      if (sized === null) return;
      const { quantity } = sized.entry;
      const funding = ctx.funding ?? "cash";
      const placement = { session, closePrice, fillsFrom, routeNote: ctx.orderVenue === "krx" ? null : `${routeLabel(ctx.orderVenue)} 설정이어도 KRX로 보냄` };
      const evalPrice = sized.check.evaluationPrice;
      submit(ctx, {
        entry: sized.entry,
        route: "KRX",
        funding,
        evalPrice,
        detail: `${formatShares(quantity)} · ${afterHoursName(session)} 종가 ${formatPrice(evalPrice, false)}원`,
        usedBuyRatio: sized.usedBuyRatio,
        resend,
        request: (_latest, check, confirmHighValue) => ({ side, price: 0, quantity, afterHours: placement, confirmHighValue, requiredAmount: check.requiredAmount, margin: check.margin, listedWhenIn: 0, funding }),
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

  return { place, placeOnReach, moveOrders, placeTyped, placeAfterHours, cancelOrders, modifyOrders, amendSide, cancelOne, cancelGroups, drop, notifyReplayLocked };
}
