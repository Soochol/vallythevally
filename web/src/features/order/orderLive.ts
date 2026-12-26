import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { AccountUpdate } from "../../api/generated/contract/AccountUpdate";
import type { AccountUpdateHolding } from "../../api/generated/contract/AccountUpdateHolding";
import type { AccountUpdateOrder } from "../../api/generated/contract/AccountUpdateOrder";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { TradingOpenOrders } from "../../api/generated/TradingOpenOrders";
import { observeOrderFill, type OrderFillReport, reportOrderFill } from "../../stores/orderSound";
import { PENDING_MEMORY_MS, pendingWrites } from "./pendingWrites";

export const ORDER_NOTICE_LIVE_MS = 30_000;

export type NoticeDetail =
  | { readonly kind: "order"; readonly order: AccountUpdateOrder; readonly filledQuantity?: number }
  | { readonly kind: "holding"; readonly holding: AccountUpdateHolding };

export function detailOf(notice: AccountUpdate): NoticeDetail | null {
  if (notice?.type === "order_changed" && notice.order !== undefined) return { kind: "order", order: notice.order, filledQuantity: notice.filledQuantity };
  if (notice?.type === "balance_changed" && notice.holding !== undefined) return { kind: "holding", holding: notice.holding };
  return null;
}

export function fillOf(order: AccountUpdateOrder, filledNow?: number): { readonly report: OrderFillReport; readonly cumulativeQuantity: number } | null {
  const cumulativeQuantity = order.quantity - order.remainingQuantity;
  if (order.state !== "filled" || cumulativeQuantity <= 0) return null;
  const filledQuantity = filledNow !== undefined && filledNow > 0 ? filledNow : cumulativeQuantity;
  return {
    report: { orderNo: order.orderNo, code: order.symbol, side: order.side, price: order.fillPrice ?? 0, filledQuantity, remaining: order.remainingQuantity },
    cumulativeQuantity,
  };
}

interface OrderEffect {
  readonly finished: string | null;
  readonly resting: boolean;
  readonly remainingOnlyShrinks: boolean;
}

const NO_EFFECT: OrderEffect = { finished: null, resting: false, remainingOnlyShrinks: false };

function ignoreUnknownState(_state: never): OrderEffect {
  return NO_EFFECT;
}

function effectOf(order: AccountUpdateOrder): OrderEffect {
  switch (order.state) {
    case "accepted":
      return { finished: null, resting: true, remainingOnlyShrinks: true };
    case "filled":
      return { finished: order.remainingQuantity === 0 ? order.orderNo : null, resting: order.remainingQuantity > 0, remainingOnlyShrinks: true };
    case "change_requested":
      return NO_EFFECT;
    case "cancelled":
      return { finished: order.originalOrderNo ?? order.orderNo, resting: false, remainingOnlyShrinks: false };
    case "amended":
      return { finished: order.originalOrderNo ?? null, resting: true, remainingOnlyShrinks: false };
    case "rejected":
      return { finished: order.orderNo, resting: false, remainingOnlyShrinks: false };
    default:
      return ignoreUnknownState(order.state);
  }
}

function firedOrder({ stopPrice: _fired, ...order }: TradingOpenOrder): TradingOpenOrder {
  return order;
}

function listedFrom(kept: readonly TradingOpenOrder[], notice: AccountUpdateOrder, origin: TradingOpenOrder | undefined, sameSymbol: TradingOpenOrder | undefined): readonly TradingOpenOrder[] {
  const index = kept.findIndex((order) => order.orderNo === notice.orderNo);
  const known = kept[index];
  const price = notice.price.kind === "limit" ? notice.price.price : 0;
  const row: TradingOpenOrder = known
    ? { ...(notice.state === "filled" ? firedOrder(known) : known), price, quantity: notice.quantity, openQuantity: notice.remainingQuantity, credit: notice.credit }
    : {
        orderNo: notice.orderNo,
        code: notice.symbol,
        name: origin?.name ?? sameSymbol?.name ?? notice.symbol,
        side: notice.side,
        quantity: notice.quantity,
        price,
        openQuantity: notice.remainingQuantity,
        status: "접수",
        orderedAt: origin?.orderedAt ?? "",
        originalOrderNo: notice.originalOrderNo ?? null,
        venue: origin?.venue ?? "krx",
        credit: notice.credit,
        ...(notice.price.kind === "after_hours_close" ? { afterHours: notice.price.session } : {}),
      };
  return known ? kept.with(index, row) : [...kept, row];
}

export function openAfterNotice(orders: readonly TradingOpenOrder[], notice: AccountUpdateOrder): readonly TradingOpenOrder[] {
  const effect = effectOf(notice);
  const listed = orders.find((order) => order.orderNo === notice.orderNo);
  if (effect.resting && effect.remainingOnlyShrinks && listed !== undefined && notice.remainingQuantity > listed.openQuantity) return orders;
  const kept = effect.finished === null ? orders : orders.filter((order) => order.orderNo !== effect.finished);
  if (!effect.resting || notice.remainingQuantity <= 0) return kept;
  const origin = listed ?? (notice.originalOrderNo === undefined ? undefined : orders.find((order) => order.orderNo === notice.originalOrderNo));
  return listedFrom(kept, notice, origin, orders.find((order) => order.code === notice.symbol));
}

function patchHoldingList(list: readonly TradingHolding[], notice: AccountUpdateHolding): TradingHolding[] | null {
  const index = list.findIndex((holding) => holding.code === notice.symbol);
  const known = list[index];
  if (notice.quantity === 0) return known ? list.filter((holding) => holding !== known) : null;
  const figures = { quantity: notice.quantity, sellableQuantity: notice.sellableQuantity, averagePrice: notice.averagePrice };
  const row: TradingHolding = known
    ? { ...known, ...figures }
    : { code: notice.symbol, name: notice.symbol, ...figures, currentPrice: notice.averagePrice, evaluationProfit: 0, profitRateCenti: null };
  return known ? list.with(index, row) : [...list, row];
}

export function balanceAfterNotice(balance: TradingBalance, notice: AccountUpdateHolding): TradingBalance {
  if (!notice.credit) {
    const next = patchHoldingList(balance.holdings, notice);
    return next === null ? balance : { ...balance, holdings: next };
  }
  const existing = balance.creditHoldings.find((holding) => holding.code === notice.symbol);
  if (notice.loanDate !== undefined && existing !== undefined) return balance;
  const next = patchHoldingList(balance.creditHoldings, notice);
  return next === null ? balance : { ...balance, creditHoldings: next };
}

interface Patch<T> {
  readonly seq: number;
  readonly apply: (data: T) => T;
}

class Overlay<T> {
  private readonly patches = new Map<string, readonly Patch<T>[]>();
  private readonly readsStartedAfter = new Map<string, readonly number[]>();

  add(account: string, patch: Patch<T>): void {
    if ((this.readsStartedAfter.get(account) ?? []).length === 0) return;
    this.patches.set(account, [...(this.patches.get(account) ?? []), patch]);
  }

  async read(account: string, startedAfter: number, load: () => Promise<T>): Promise<T> {
    this.readsStartedAfter.set(account, [...(this.readsStartedAfter.get(account) ?? []), startedAfter]);
    try {
      const data = await load();
      return (this.patches.get(account) ?? []).filter((patch) => patch.seq > startedAfter).reduce<T>((next, patch) => patch.apply(next), data);
    } finally {
      this.finishRead(account, startedAfter);
    }
  }

  size(): number {
    return [...this.patches.values()].reduce((total, patches) => total + patches.length, 0);
  }

  private finishRead(account: string, startedAfter: number): void {
    const reads = [...(this.readsStartedAfter.get(account) ?? [])];
    reads.splice(reads.indexOf(startedAfter), 1);
    if (reads.length === 0) {
      this.readsStartedAfter.delete(account);
      this.patches.delete(account);
      return;
    }
    this.readsStartedAfter.set(account, reads);
    const oldest = Math.min(...reads);
    this.patches.set(account, (this.patches.get(account) ?? []).filter((patch) => patch.seq > oldest));
  }
}

interface Remembered<T> {
  readonly value: T;
  readonly at: number;
}

function forgetOlderThan<V>(memory: Map<string, V>, now: number, lifetimeMs: number, atOf: (value: V) => number): void {
  for (const [key, value] of memory) if (now - atOf(value) >= lifetimeMs) memory.delete(key);
}

export interface RetainedCounts {
  readonly heard: number;
  readonly finished: number;
  readonly fills: number;
  readonly fillNos: number;
  readonly remaining: number;
  readonly patches: number;
}

export class OrderNotices {
  private seq = 0;
  private readonly open = new Overlay<TradingOpenOrders>();
  private readonly balance = new Overlay<TradingBalance>();
  private readonly heardAt = new Map<string, number>();
  private readonly finishedAt = new Map<string, number>();
  private readonly fills = new Map<string, { readonly report: OrderFillReport; readonly at: number }>();
  private readonly fillNoAt = new Map<string, number>();
  private readonly lowestRemaining = new Map<string, Remembered<number>>();
  private forgetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly client: QueryClient) {}

  hear(account: string, detail: NoticeDetail, keys: { readonly open: QueryKey; readonly balance: QueryKey }): void {
    this.seq += 1;
    this.heardAt.set(account, Date.now());
    this.forgetLater();
    if (detail.kind === "holding") {
      const apply = (data: TradingBalance) => balanceAfterNotice(data, detail.holding);
      this.balance.add(account, { seq: this.seq, apply });
      this.patchCache(keys.balance, apply);
      return;
    }
    if (this.outdated(account, detail.order)) return;
    this.noteRemaining(account, detail.order);
    this.signalFill(account, detail.order, detail.filledQuantity);
    const apply = (data: TradingOpenOrders) => ({ ...data, orders: [...openAfterNotice(data.orders, detail.order)] });
    this.open.add(account, { seq: this.seq, apply });
    const effect = effectOf(detail.order);
    const finished = effect.resting && effect.finished === detail.order.orderNo ? null : effect.finished;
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

  retainedCounts(): RetainedCounts {
    return {
      heard: this.heardAt.size,
      finished: this.finishedAt.size,
      fills: this.fills.size,
      fillNos: this.fillNoAt.size,
      remaining: this.lowestRemaining.size,
      patches: this.open.size() + this.balance.size(),
    };
  }

  openAfter(account: string, read: () => Promise<TradingOpenOrders>): Promise<TradingOpenOrders> {
    return this.open.read(account, this.seq, read);
  }

  balanceAfter(account: string, read: () => Promise<TradingBalance>): Promise<TradingBalance> {
    return this.balance.read(account, this.seq, read);
  }

  private outdated(account: string, order: AccountUpdateOrder): boolean {
    const effect = effectOf(order);
    if (!effect.resting) return false;
    if (this.finished(account, order.orderNo)) return true;
    const lowest = this.lowestRemaining.get(`${account}|${order.orderNo}`);
    return effect.remainingOnlyShrinks && lowest !== undefined && Date.now() - lowest.at < PENDING_MEMORY_MS && order.remainingQuantity > lowest.value;
  }

  private noteRemaining(account: string, order: AccountUpdateOrder): void {
    const effect = effectOf(order);
    if (!effect.resting && !effect.remainingOnlyShrinks) return;
    const key = `${account}|${order.orderNo}`;
    const lowest = this.lowestRemaining.get(key);
    const fresh = lowest !== undefined && Date.now() - lowest.at < PENDING_MEMORY_MS;
    const value = effect.remainingOnlyShrinks && fresh ? Math.min(lowest.value, order.remainingQuantity) : order.remainingQuantity;
    this.lowestRemaining.set(key, { value, at: Date.now() });
  }

  private forgetLater(): void {
    if (this.forgetTimer !== null) return;
    this.forgetTimer = setTimeout(() => {
      this.forgetTimer = null;
      this.forgetExpired();
      const counts = this.retainedCounts();
      if (counts.heard + counts.finished + counts.fills + counts.fillNos + counts.remaining > 0) this.forgetLater();
    }, PENDING_MEMORY_MS);
  }

  private forgetExpired(): void {
    const now = Date.now();
    forgetOlderThan(this.heardAt, now, ORDER_NOTICE_LIVE_MS, (at) => at);
    forgetOlderThan(this.finishedAt, now, PENDING_MEMORY_MS, (at) => at);
    forgetOlderThan(this.fills, now, PENDING_MEMORY_MS, (seen) => seen.at);
    forgetOlderThan(this.fillNoAt, now, PENDING_MEMORY_MS, (at) => at);
    forgetOlderThan(this.lowestRemaining, now, PENDING_MEMORY_MS, (seen) => seen.at);
  }

  private signalFill(account: string, order: AccountUpdateOrder, filledNow: number | undefined): void {
    const fill = fillOf(order, filledNow);
    if (fill === null || this.heardFillNo(account, order)) return;
    this.fills.set(`${account}|${order.orderNo}`, { report: fill.report, at: Date.now() });
    observeOrderFill(this.client, account, { orderNo: order.orderNo, quantity: null, cumulativeQuantity: fill.cumulativeQuantity });
    reportOrderFill(fill.report);
  }

  private heardFillNo(account: string, order: AccountUpdateOrder): boolean {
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
