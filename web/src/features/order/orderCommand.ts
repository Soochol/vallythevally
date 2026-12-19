import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Venue } from "../../api/generated/Venue";
import { formatPrice } from "../../lib/format";
import { formatShares } from "../market-window/format";
import type { AmendBatch } from "./amendBatch";
import { UNSUPPORTED_TEXT } from "./statusText";
import type { OrderConfirmRequest } from "./OrderConfirm";
import { ETF_ETN_AFTER_HOURS_TEXT, isEtfOrEtnAfterHours, sellQuantityAtPrice } from "./holdingSummary";
import { withDirectionJosa } from "./josa";
import type { CurrentAccount } from "./orderAccount";
import { AMEND_UNSUPPORTED_TEXT, canAmend, priceKindSupported } from "../../orders/order/orderCapabilities";
import { setOrderFunding } from "./orderApi";
import {
  amendBuyProblem,
  buyBlock,
  buyRatioLabel,
  type BuyRatioPercent,
  type Capacity,
  capacityProblem,
  type DragOutcome,
  type DragSource,
  marginOf,
  needsHighValueConfirm,
  orderAmount,
  orderQuantityForPrice,
  planAmendAll,
  planCancel,
  type PriceGroup,
  type PriceKey,
} from "./orderRules";
import { routeLabel } from "../../layout/windows/orderSettings";
import type { PendingWrite } from "./pendingWrites";
import { CANCEL_REFUSAL, type OrderStatus, REJECT_TEXT, statusOfReplayLocked } from "./statusText";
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
  readonly cancelOne: (orderNo: string) => void;
  readonly cancelPrices: (targets: readonly PriceGroup[]) => void;
  readonly say: (status: OrderStatus) => void;
  readonly setConfirm: (request: OrderConfirmRequest) => void;
  readonly rememberEntry: (quantity: number, usedAt: number) => void;
  readonly clearBuyRatio: () => void;
  readonly disableBookReplay: () => void;
  readonly readPending: () => readonly PendingWrite[];
  readonly nowMs: () => number;
}

export interface OrderCommands {
  readonly place: (side: OrderSide, price: number, cappedQuantity?: number) => void;
  readonly placeTyped: (side: OrderSide, orderType: OrderType, price: number | null, quantity: number, referencePrice: number | null, upperLimit: number | null) => void;
  readonly modifyOrders: (side: OrderSide, price: number, orders: readonly TradingOpenOrder[], to: number) => void;
  readonly amendSide: (side: OrderSide, to: number, only?: ReadonlySet<string>) => void;
  readonly cancelOne: (orderNo: string) => void;
  readonly cancelGroups: (keys: readonly PriceKey[]) => void;
  readonly drop: (source: DragSource, outcome: DragOutcome) => void;
  readonly notifyReplayLocked: () => void;
}

export const SCOPE_CHANGED_TEXT = "계좌나 종목이 바뀌어 보내지 않았습니다";
export const NOTHING_TO_AMEND: OrderStatus = { tone: "info", text: "정정할 주문이 없습니다", fades: true };

const routesOf = (orders: readonly TradingOpenOrder[]): string => [...new Set(orders.map((order) => routeLabel(order.venue)))].join("·");
const quantityOf = (orders: readonly TradingOpenOrder[]): number => orders.reduce((sum, order) => sum + order.openQuantity, 0);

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

  const submit = (ctx: OrderCommandContext, side: OrderSide, price: number, quantity: number, usedBuyRatio: boolean) => {
    const funding = ctx.funding ?? "cash";
    const margin = side === "buy" ? marginOf(orderAmount(price, quantity), ctx.capacity.buying) : 0;
    const send = (confirmHighValue: boolean) => {
      guardNewOrder(() => {
        const latest = readContext();
        const listedWhenIn =
          side === "sell" ? sellQuantityAtPrice(latest.groups, sink.readPending(), latest.code, price, latest.openOrdersListedAt) + quantity : 0;
        sink.place({ side, price, quantity, confirmHighValue, margin, listedWhenIn, funding });
        if (usedBuyRatio) sink.clearBuyRatio();
        else if (latest.keepLastEntry) sink.rememberEntry(quantity, sink.nowMs());
      });
    };
    const highValue = needsHighValueConfirm(price, quantity);
    if (highValue || ctx.confirmOrders) {
      ask(ctx, {
        route: routeLabel(ctx.orderVenue),
        side,
        credit: funding === "credit",
        verb: "주문",
        detail: `${formatShares(quantity)} · ${formatPrice(price, false)}원`,
        amount: price * quantity,
        count: 1,
        highValue,
        run: () => send(highValue),
      });
    } else {
      send(false);
    }
  };

  const place = (side: OrderSide, price: number, cappedQuantity?: number) => {
    guardNewOrder(() => {
      const ctx = readContext();
      if (ctx.nxtNotTraded) {
        sink.say({ tone: "error", text: REJECT_TEXT.nxt_unavailable });
        return;
      }
      if (isEtfOrEtnAfterHours(Math.floor(sink.nowMs() / 1000), ctx.symbolInfo ?? null)) {
        sink.say({ tone: "error", text: ETF_ETN_AFTER_HOURS_TEXT });
        return;
      }
      const activeBuyRatio = cappedQuantity === undefined && side === "buy" ? (ctx.buyRatio ?? null) : null;
      const dynamicBuyRatio = activeBuyRatio !== null && ctx.capacity.buying !== null;
      const orderQuantity = cappedQuantity ?? orderQuantityForPrice(side, price, ctx.quantity, ctx.capacity.buying, activeBuyRatio);
      if (dynamicBuyRatio && orderQuantity === 0) {
        const block = buyBlock(price, 1, ctx.capacity.buying);
        if (block) {
          sink.say({ tone: "error", text: block.text });
          return;
        }
        sink.say({ tone: "error", text: `${buyRatioLabel(activeBuyRatio)} 계산 결과가 1주 미만입니다` });
        return;
      }
      const problem = capacityProblem(side, orderQuantity, ctx.capacity);
      if (problem) {
        sink.say({ tone: "error", text: problem });
        return;
      }
      const block = side === "buy" ? buyBlock(price, orderQuantity, ctx.capacity.buying) : null;
      if (block) {
        sink.say({
          tone: "error",
          text: block.text,
          action: block.cashMarginFits
            ? { label: "현금+미수로 바꾸기", run: () => void setOrderFunding("cash_margin", ctx.currentAccount?.ref ?? null) }
            : block.maxQuantity > 0
              ? { label: `${withDirectionJosa(block.maxQuantity)} 보내기`, run: () => place(side, price, block.maxQuantity) }
              : undefined,
        });
        return;
      }
      submit(ctx, side, price, orderQuantity, dynamicBuyRatio);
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
      const problem = side === "buy" ? amendBuyProblem(orders, to, ctx.capacity) : null;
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
      const problem = side === "buy" ? amendBuyProblem(orders, to, ctx.capacity) : null;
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

  const cancelGroups = (keys: readonly PriceKey[]) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const plan = planCancel(ctx.groups, sink.readPending(), ctx.code, keys);
      if (!ctx.confirmOrders || plan.kind !== "ready") {
        sendCancelGroups(keys);
        return;
      }
      const sides = [...new Set(plan.targets.map((group) => group.side))];
      const orders = plan.targets.flatMap((group) => group.orders);
      const prices = [...new Set(plan.targets.map((group) => group.price))];
      ask(ctx, {
        route: null,
        side: sides.length === 1 ? sides[0]! : null,
        verb: "취소",
        detail: [`${plan.orderCount}건`, formatShares(quantityOf(orders) + plan.sendingQuantity), ...(prices.length === 1 ? [`${formatPrice(prices[0]!, false)}원`] : [])].join(" · "),
        amount: null,
        count: plan.orderCount,
        highValue: false,
        run: () => sendCancelGroups(keys),
      });
    });
  };

  const knownOrder = (ctx: OrderCommandContext, orderNo: string): TradingOpenOrder | undefined =>
    ctx.openOrders?.find((order) => order.orderNo === orderNo) ?? [...ctx.groups.values()].flatMap((group) => group.orders).find((order) => order.orderNo === orderNo);

  const cancelOne = (orderNo: string) => {
    guardReplayLock(() => {
      const ctx = readContext();
      const run = () => guardReplayLock(() => sink.cancelOne(orderNo));
      if (!ctx.confirmOrders) {
        run();
        return;
      }
      const order = knownOrder(ctx, orderNo);
      ask(ctx, {
        ...(order && order.code !== ctx.code ? { name: order.name || order.code, code: order.code } : {}),
        route: null,
        side: order?.side ?? null,
        credit: order?.credit,
        verb: "취소",
        detail: order ? `${formatShares(order.openQuantity)} · ${formatPrice(order.price, false)}원` : `주문번호 ${orderNo}`,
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

  const placeTyped = (side: OrderSide, orderType: OrderType, price: number | null, orderQuantity: number, referencePrice: number | null, upperLimit: number | null) => {
    guardNewOrder(() => {
      const ctx = readContext();
      if (ctx.nxtNotTraded) {
        sink.say({ tone: "error", text: REJECT_TEXT.nxt_unavailable });
        return;
      }
      if (isEtfOrEtnAfterHours(Math.floor(sink.nowMs() / 1000), ctx.symbolInfo ?? null)) {
        sink.say({ tone: "error", text: ETF_ETN_AFTER_HOURS_TEXT });
        return;
      }
      if (!priceKindSupported(ctx.capabilities, orderType)) {
        sink.say({ tone: "error", text: "이 계좌는 선택한 주문 유형을 지원하지 않습니다" });
        return;
      }
      if (orderType === "limit" && (price === null || !(price > 0))) {
        sink.say({ tone: "error", text: "가격을 입력하세요" });
        return;
      }
      const problem = capacityProblem(side, orderQuantity, ctx.capacity);
      if (problem) {
        sink.say({ tone: "error", text: problem });
        return;
      }
      const evalPrice = orderType === "limit"
        ? price!
        : orderType === "market" && side === "buy"
          ? (upperLimit ?? referencePrice ?? 0)
          : (referencePrice ?? 0);
      if (side === "buy" && evalPrice > 0) {
        const block = buyBlock(evalPrice, orderQuantity, ctx.capacity.buying);
        if (block) {
          sink.say({
            tone: "error",
            text: block.text,
            action: block.maxQuantity > 0
              ? { label: `${withDirectionJosa(block.maxQuantity)} 보내기`, run: () => placeTyped(side, orderType, price, block.maxQuantity, referencePrice, upperLimit) }
              : undefined,
          });
          return;
        }
      }
      const displayPrice = orderType === "limit" ? price! : (referencePrice ?? 0);
      const funding = ctx.funding ?? "cash";
      const margin = side === "buy" && evalPrice > 0 ? marginOf(orderAmount(evalPrice, orderQuantity), ctx.capacity.buying) : 0;
      const send = (confirmHighValue: boolean) => {
        guardNewOrder(() => {
          const latest = readContext();
          const listedWhenIn = side === "sell" && orderType === "limit"
            ? sellQuantityAtPrice(latest.groups, sink.readPending(), latest.code, price!, latest.openOrdersListedAt) + orderQuantity
            : 0;
          sink.place({ side, orderType, price: orderType === "limit" ? price! : 0, quantity: orderQuantity, confirmHighValue, margin, listedWhenIn, funding });
          if (latest.keepLastEntry) sink.rememberEntry(orderQuantity, sink.nowMs());
        });
      };
      const highValue = displayPrice > 0 && needsHighValueConfirm(displayPrice, orderQuantity);
      if (highValue || ctx.confirmOrders) {
        const detail = orderType === "limit"
          ? `${formatShares(orderQuantity)} · ${formatPrice(price!, false)}원`
          : `${formatShares(orderQuantity)} · ${orderType === "market" ? "시장가" : "최유리"}`;
        ask(ctx, {
          route: routeLabel(ctx.orderVenue),
          side,
          credit: funding === "credit",
          verb: "주문",
          detail,
          amount: displayPrice > 0 ? displayPrice * orderQuantity : null,
          count: 1,
          highValue,
          run: () => send(highValue),
        });
      } else {
        send(false);
      }
    });
  };

  return { place, placeTyped, modifyOrders, amendSide, cancelOne, cancelGroups, drop, notifyReplayLocked };
}
