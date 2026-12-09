import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { OrderPrice } from "../../api/generated/contract/OrderPrice";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { TradingOpenOrders } from "../../api/generated/TradingOpenOrders";
import { observeOrderFill, type OrderFillReport, reportOrderFill } from "./orderSound";
import { PENDING_MEMORY_MS, pendingWrites } from "./pendingWrites";

export const ORDER_NOTICE_LIVE_MS = 30_000;

export interface NoticeOrder {
  readonly orderNo: string;
  readonly originalOrderNo?: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly price: OrderPrice;
  readonly quantity: number;
  readonly remainingQuantity: number;
  readonly state: "accepted" | "filled" | "change_requested" | "cancelled" | "amended" | "rejected";
  readonly fillPrice?: number;
  readonly fillNo?: string;
}

export interface NoticeHolding {
  readonly symbol: string;
  readonly quantity: number;
  readonly sellableQuantity: number;
  readonly averagePrice: number;
}

export type AccountNotice =
  | { readonly type: "order_changed"; readonly order?: NoticeOrder; readonly filledQuantity?: number }
  | { readonly type: "balance_changed"; readonly holding?: NoticeHolding };

export type NoticeDetail =
  | { readonly kind: "order"; readonly order: NoticeOrder; readonly filledQuantity?: number }
  | { readonly kind: "holding"; readonly holding: NoticeHolding };

export function detailOf(notice: AccountNotice | undefined): NoticeDetail | null {
  if (notice?.type === "order_changed" && notice.order !== undefined) return { kind: "order", order: notice.order, filledQuantity: notice.filledQuantity };
  if (notice?.type === "balance_changed" && notice.holding !== undefined) return { kind: "holding", holding: notice.holding };
  return null;
}

export type Reread = "open" | "executions" | "balance" | "orderable";

export const WRITE_REREADS: readonly Reread[] = ["open", "orderable"];

export function rereadsOf(detail: NoticeDetail): readonly Reread[] {
  if (detail.kind === "holding") return ["balance"];
  const filled = detail.order.state === "filled" || (detail.filledQuantity ?? 0) > 0;
  return filled ? ["open", "executions", "balance", "orderable"] : WRITE_REREADS;
}

export function fillOf(order: NoticeOrder, filledNow?: number): { readonly report: OrderFillReport; readonly cumulativeQuantity: number } | null {
  const cumulativeQuantity = order.quantity - order.remainingQuantity;
  if (order.state !== "filled" || cumulativeQuantity <= 0) return null;
  const filledQuantity = filledNow !== undefined && filledNow > 0 ? filledNow : cumulativeQuantity;
  return {
    report: { orderNo: order.orderNo, code: order.symbol, side: order.side, price: order.fillPrice ?? 0, filledQuantity, remaining: order.remainingQuantity },
    cumulativeQuantity,
  };
}

export function finishedOrderNo(order: NoticeOrder): string | null {
  switch (order.state) {
    case "cancelled":
      return order.originalOrderNo ?? order.orderNo;
    case "amended":
      return order.originalOrderNo ?? null;
    case "rejected":
      return order.orderNo;
    case "filled":
      return order.remainingQuantity === 0 ? order.orderNo : null;
    default:
      return null;
  }
}

function listedFrom(orders: readonly TradingOpenOrder[], notice: NoticeOrder): readonly TradingOpenOrder[] {
  const index = orders.findIndex((order) => order.orderNo === notice.orderNo);
  const known = orders[index];
  const price = notice.price.kind === "limit" ? notice.price.price : 0;
  const row: TradingOpenOrder = known
    ? { ...known, price, quantity: notice.quantity, openQuantity: notice.remainingQuantity }
    : {
        orderNo: notice.orderNo,
        code: notice.symbol,
        name: orders.find((order) => order.code === notice.symbol)?.name ?? notice.symbol,
        side: notice.side,
        quantity: notice.quantity,
        price,
        openQuantity: notice.remainingQuantity,
        status: "접수",
        orderedAt: "",
        originalOrderNo: null,
        venue: "krx",
      };
  return known ? orders.with(index, row) : [...orders, row];
}

export function openAfterNotice(orders: readonly TradingOpenOrder[], notice: NoticeOrder): readonly TradingOpenOrder[] {
  if (notice.state === "change_requested") return orders;
  const finished = finishedOrderNo(notice);
  const kept = finished === null ? orders : orders.filter((order) => order.orderNo !== finished);
  const rests = notice.state === "accepted" || notice.state === "amended" || (notice.state === "filled" && notice.remainingQuantity > 0);
  return rests && notice.remainingQuantity > 0 ? listedFrom(kept, notice) : kept;
}

export function balanceAfterNotice(balance: TradingBalance, notice: NoticeHolding): TradingBalance {
  const index = balance.holdings.findIndex((holding) => holding.code === notice.symbol);
  const known = balance.holdings[index];
  if (notice.quantity === 0) return known ? { ...balance, holdings: balance.holdings.filter((holding) => holding !== known) } : balance;
  const figures = { quantity: notice.quantity, sellableQuantity: notice.sellableQuantity, averagePrice: notice.averagePrice };
  const row: TradingHolding = known
    ? { ...known, ...figures }
    : { code: notice.symbol, name: notice.symbol, ...figures, currentPrice: notice.averagePrice, evaluationProfit: 0, profitRateCenti: null };
  return { ...balance, holdings: known ? balance.holdings.with(index, row) : [...balance.holdings, row] };
}

interface Patch<T> {
  readonly seq: number;
  readonly apply: (data: T) => T;
}

class Overlay<T> {
  private readonly patches = new Map<string, readonly Patch<T>[]>();

  add(account: string, patch: Patch<T>): void {
    this.patches.set(account, [...(this.patches.get(account) ?? []), patch]);
  }

  settle(account: string, startedAfter: number, data: T): T {
    const later = (this.patches.get(account) ?? []).filter((patch) => patch.seq > startedAfter);
    this.patches.set(account, later);
    return later.reduce((next, patch) => patch.apply(next), data);
  }
}

export class OrderNotices {
  private seq = 0;
  private readonly open = new Overlay<TradingOpenOrders>();
  private readonly balance = new Overlay<TradingBalance>();
  private readonly heardAt = new Map<string, number>();
  private readonly finishedAt = new Map<string, number>();
  private readonly fills = new Map<string, { readonly report: OrderFillReport; readonly at: number }>();
  private readonly fillNoAt = new Map<string, number>();

  constructor(private readonly client: QueryClient) {}

  hear(account: string, detail: NoticeDetail, keys: { readonly open: QueryKey; readonly balance: QueryKey }): void {
    this.seq += 1;
    this.heardAt.set(account, Date.now());
    if (detail.kind === "holding") {
      const apply = (data: TradingBalance) => balanceAfterNotice(data, detail.holding);
      this.balance.add(account, { seq: this.seq, apply });
      this.patchCache(keys.balance, apply);
      return;
    }
    this.signalFill(account, detail.order, detail.filledQuantity);
    const apply = (data: TradingOpenOrders) => ({ ...data, orders: [...openAfterNotice(data.orders, detail.order)] });
    this.open.add(account, { seq: this.seq, apply });
    const finished = finishedOrderNo(detail.order);
    if (finished !== null) {
      this.finishedAt.set(`${account}|${finished}`, Date.now());
      pendingWrites.forget(detail.order.symbol, finished);
    }
    this.patchCache(keys.open, apply);
  }

  live(account: string): boolean {
    const heard = this.heardAt.get(account);
    return heard !== undefined && Date.now() - heard < ORDER_NOTICE_LIVE_MS;
  }

  finished(account: string, orderNo: string): boolean {
    const at = this.finishedAt.get(`${account}|${orderNo}`);
    return at !== undefined && Date.now() - at < PENDING_MEMORY_MS;
  }

  fillSeen(account: string, orderNo: string): OrderFillReport | null {
    const seen = this.fills.get(`${account}|${orderNo}`);
    return seen !== undefined && Date.now() - seen.at < PENDING_MEMORY_MS ? seen.report : null;
  }

  async openAfter(account: string, read: () => Promise<TradingOpenOrders>): Promise<TradingOpenOrders> {
    const startedAfter = this.seq;
    return this.open.settle(account, startedAfter, await read());
  }

  async balanceAfter(account: string, read: () => Promise<TradingBalance>): Promise<TradingBalance> {
    const startedAfter = this.seq;
    return this.balance.settle(account, startedAfter, await read());
  }

  private signalFill(account: string, order: NoticeOrder, filledNow: number | undefined): void {
    const fill = fillOf(order, filledNow);
    if (fill === null || this.heardFillNo(account, order)) return;
    this.fills.set(`${account}|${order.orderNo}`, { report: fill.report, at: Date.now() });
    observeOrderFill(this.client, account, { orderNo: order.orderNo, quantity: null, cumulativeQuantity: fill.cumulativeQuantity });
    reportOrderFill(fill.report);
  }

  private heardFillNo(account: string, order: NoticeOrder): boolean {
    if (order.fillNo === undefined) return false;
    const key = `${account}|${order.orderNo}|${order.fillNo}`;
    const at = this.fillNoAt.get(key);
    this.fillNoAt.set(key, Date.now());
    return at !== undefined && Date.now() - at < PENDING_MEMORY_MS;
  }

  private patchCache<T>(queryKey: QueryKey, apply: (data: T) => T): void {
    const updatedAt = this.client.getQueryState(queryKey)?.dataUpdatedAt;
    this.client.setQueryData<T>(queryKey, (data) => (data === undefined ? undefined : apply(data)), { updatedAt });
  }
}

const books = new WeakMap<QueryClient, OrderNotices>();

export function noticesOf(client: QueryClient): OrderNotices {
  let book = books.get(client);
  if (book === undefined) {
    book = new OrderNotices(client);
    books.set(client, book);
  }
  return book;
}
