import type { TradingExecution } from "../api/generated/TradingExecution";
import type { Fill } from "../api/generated/contract/Fill";
import { useOutageStore } from "../api/outage/outageStore";
import type { FillDay } from "../api/generated/contract/FillDay";
import type { OrderFunding } from "../api/generated/contract/OrderFunding";
import type { TradingCreditOrderable } from "../api/generated/TradingCreditOrderable";
import { cashMarginLimit } from "./order/funds";
import type { NotedCommand } from "./order/notedCommand";
import { canAmend, capabilitiesOf, orderVenueOf, priceKindSupported, routeOfOrderVenue, routeSupported } from "./order/orderCapabilities";
import { isBroker } from "../lib/brokers";
import { KST_OFFSET_SECONDS } from "../lib/kst";
import { isAccountCall } from "../vault/accountQuery";
import { isBrokerAccount, userAccountTail } from "../vault/brokerKeys";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayAccount } from "../api/generated/contract/GatewayAccount";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayError } from "../api/generated/contract/GatewayError";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { GatewayReply } from "../api/generated/contract/GatewayReply";
import type { Holding } from "../api/generated/contract/Holding";
import type { OpenOrder } from "../api/generated/contract/OpenOrder";
import type { OrderCommand as GatewayCommand } from "../api/generated/contract/OrderCommand";
import type { OrderEvent } from "../api/generated/contract/OrderEvent";
import type { OrderPrice } from "../api/generated/contract/OrderPrice";
import type { PriceKind } from "../api/generated/contract/profile/PriceKind";
import type { OrderVenue } from "../api/generated/contract/OrderVenue";
import type { TradingCapabilities } from "../api/generated/contract/profile/TradingCapabilities";
import type { OrderCancelInput } from "../api/generated/OrderCancelInput";
import type { OrderCommand } from "../api/generated/OrderCommand";
import type { OrderCommands } from "../api/generated/OrderCommands";
import type { OrderModifyInput } from "../api/generated/OrderModifyInput";
import type { OrderPlaceInput } from "../api/generated/OrderPlaceInput";
import type { OrderReconciliation } from "../api/generated/OrderReconciliation";
import type { OrderRejectReason } from "../api/generated/OrderRejectReason";
import type { OrdersAccountCheck } from "../api/generated/OrdersAccountCheck";
import type { OrdersStatus } from "../api/generated/OrdersStatus";
import type { TradingAccountNumber } from "../api/generated/TradingAccountNumber";
import type { TradingBalance } from "../api/generated/TradingBalance";
import type { TradingExecutions } from "../api/generated/TradingExecutions";
import type { TradingFunds } from "../api/generated/TradingFunds";
import type { TradingHolding } from "../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../api/generated/TradingOpenOrder";
import type { TradingOpenOrders } from "../api/generated/TradingOpenOrders";
import type { TradingOrderable } from "../api/generated/TradingOrderable";
import type { OrderSide } from "../api/generated/OrderSide";
import type { Venue } from "../api/generated/Venue";
import { ApiRequestError } from "../api/http";
import type { BrokerExecutionHistory, BrokerPast } from "../api/executionHistory";
import type { RealizedDaySale } from "../api/realizedSales";
import { base64url, type DeviceSigner } from "../feed/ticket";
import { OrderUnanswered } from "./unanswered";
import { OrderNotSent } from "./notSent";
import type { OrderFence } from "./order/unresolved";
import { confirmByUser, type OrderAudit } from "../vault/engine/orderAudit";
import { signOrder, signResolution } from "./signing";

export interface OrderCallOptions {
  readonly confirmHighValue?: boolean;
}

export interface OrderCaller {
  call(call: GatewayCall, options?: OrderCallOptions): Promise<GatewayOutcome>;
  withdraw?(idempotencyKey: string): void;
}

export interface PlaceHandOver {
  withdrawn(): boolean;
  handedOver(withdraw: () => void): void;
}

export interface AcceptedCancelInput {
  readonly account?: string;
  readonly batchId: string;
  readonly code: string;
  readonly orderNo: string;
  readonly quantity: number;
}

export const CANCELS_IN_FLIGHT = 20;

export interface CancelPricesInput {
  readonly account?: string;
  readonly batchId: string;
  readonly code: string;
  readonly prices: readonly { readonly side: OrderSide; readonly price: number }[];
}

export interface CancelBatchWatch {
  claim(orderNo: string): boolean;
  progress(command: OrderCommand | null, done: number, total: number): void;
}

export interface CancelBatchResult extends OrderCommands {
  readonly alreadyDone: readonly string[];
}

const DONE_ELSEWHERE_REASONS: ReadonlySet<OrderRejectReason | null> = new Set(["kiwoom_rejected", "order_not_found"]);

export async function goneAmong(commands: readonly OrderCommand[], listedOrderNos: () => Promise<ReadonlySet<string>>): Promise<readonly string[]> {
  const refused = commands.flatMap((command) => (command.state === "rejected" && DONE_ELSEWHERE_REASONS.has(command.reason) && command.targetOrderNo !== null ? [command.targetOrderNo] : []));
  if (refused.length === 0) return [];
  try {
    const listed = await listedOrderNos();
    return refused.filter((orderNo) => !listed.has(orderNo));
  } catch {
    return [];
  }
}

async function settleAtMost<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next++;
      [results[index]] = await Promise.allSettled([run(items[index]!)]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return results;
}

export interface CommandStore {
  load(accountRef: string): NotedCommand[];
  save(accountRef: string, commands: readonly NotedCommand[]): void;
}

export function memoryCommands(): CommandStore {
  const lists = new Map<string, NotedCommand[]>();
  return { load: (ref) => [...(lists.get(ref) ?? [])], save: (ref, commands) => lists.set(ref, [...commands]) };
}

const COMMANDS_KEY = "tikk-gw-commands:";

export function browserCommands(): CommandStore {
  const fallback = memoryCommands();
  return {
    load: (ref) => {
      try {
        const text = localStorage.getItem(COMMANDS_KEY + ref);
        return text === null ? fallback.load(ref) : (JSON.parse(text) as NotedCommand[]);
      } catch {
        return fallback.load(ref);
      }
    },
    save: (ref, commands) => {
      fallback.save(ref, commands);
      try {
        localStorage.setItem(COMMANDS_KEY + ref, JSON.stringify(commands));
      } catch {
        return;
      }
    },
  };
}

export interface FundingStore {
  load(accountRef: string): OrderFunding;
  save(accountRef: string, funding: OrderFunding): void;
  subscribe(listener: () => void): () => void;
}

const FUNDING_KEY = "tikk-gw-funding:";

function createFundingStore(
  storage?: { load(ref: string): OrderFunding | null; save(ref: string, funding: OrderFunding): void },
): FundingStore {
  const fallback = new Map<string, OrderFunding>();
  const listeners = new Set<() => void>();
  const load = (ref: string): OrderFunding => storage?.load(ref) ?? fallback.get(ref) ?? "cash";
  return {
    load,
    save: (ref, funding) => {
      const prev = load(ref);
      fallback.set(ref, funding);
      storage?.save(ref, funding);
      if (prev === funding) return;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const memoryFunding = (): FundingStore => createFundingStore();

export const browserFunding = (): FundingStore =>
  createFundingStore({
    load: (ref) => {
      try {
        const stored = localStorage.getItem(FUNDING_KEY + ref);
        return stored === null ? null : stored === "credit" || stored === "cash_margin" ? stored : "cash";
      } catch {
        return null;
      }
    },
    save: (ref, funding) => {
      try {
        localStorage.setItem(FUNDING_KEY + ref, funding);
      } catch {
        return;
      }
    },
  });

export interface OrdersDeps {
  readonly gateway: OrderCaller;
  readonly commands: CommandStore;
  readonly funding?: FundingStore;
  readonly signer: DeviceSigner;
  readonly now: () => number;
  readonly nameOf: (code: string) => Promise<string>;
  readonly noteOf?: (idempotencyKey: string) => string | undefined;
  readonly queryNoteOf?: (key: string) => string | undefined;
  readonly fence?: OrderFence;
  readonly audit?: Pick<OrderAudit, "result">;
  readonly bind?: () => Promise<void>;
}

export const NOT_PLACED_TEXT = "주문되지 않음";
const REFUSED_TEXT = "요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요";

const MAX_COMMANDS = 200;
const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;

export const NOT_CONNECTED_TEXT = "연결된 증권사 키가 없습니다. 시스템 설정에서 금고의 키를 등록하세요";

export const accountRefOf = (target: BrokerAccountRef): string => `${target.broker}:${target.brokerAccount}`;

export function targetOf(ref: string): BrokerAccountRef | null {
  const [broker, account, extra] = ref.split(":");
  if (extra !== undefined || !isBrokerAccount(account)) return null;
  return isBroker(broker) ? { broker, brokerAccount: account } : null;
}

export class OrderRefused extends ApiRequestError {
  constructor(readonly error: GatewayError, message?: string) {
    super(
      error.code === "not_connected" ? "not_prepared" : error.code === "rate_limited" ? "conflict" : "kiwoom_unavailable",
      message ?? (error.code === "not_connected" ? NOT_CONNECTED_TEXT : REFUSED_TEXT),
      {
        reason: error.code === "rate_limited" ? "rate_limited" : error.code === "not_connected" ? "not_connected" : error.code === "auth_blocked" ? "auth_blocked" : null,
        retryAt: error.retryAtMs === undefined ? null : Math.ceil(error.retryAtMs / 1000),
        manualActionRequired: error.manualActionRequired,
      },
    );
    this.name = "OrderRefused";
  }
}

const NOT_CREDIT_ACCOUNT_REJECTION = /신용계좌 전용/;

export const isNotCreditAccountError = (error: unknown): boolean =>
  error instanceof OrderRefused && error.error.code === "business_rejected" && NOT_CREDIT_ACCOUNT_REJECTION.test(error.message);

export function rejectReasonOf(error: GatewayError): OrderRejectReason {
  switch (error.code) {
    case "not_connected":
    case "key_in_use":
    case "cell_full":
      return "not_connected";
    case "order_switch_off":
      return "orders_off";
    case "auth_blocked":
    case "auth_uncertain":
    case "token_invalid":
      return "auth_blocked";
    case "unknown_broker_account":
      return "account_changed";
    case "business_rejected":
      return "kiwoom_rejected";
    case "broker_unavailable":
      return "kiwoom_unavailable";
    case "over_cash_limit":
      return "buy_over_buying_power";
    case "unknown_pending":
      return "unknown_pending";
    default:
      return "not_sent";
  }
}

const venueOf = (venue: Venue | null): OrderVenue => (venue === null ? "krx" : orderVenueOf(venue));

function limitPrice(price: OrderPrice): number {
  switch (price.kind) {
    case "limit":
      return price.price;
    case "stop_limit":
      return price.limit;
    case "market":
    case "best_limit":
    case "after_hours_close":
      return 0;
  }
}

function placePrice(kind: PriceKind, input: OrderPlaceInput): OrderPrice {
  switch (kind) {
    case "limit":
      return { kind, price: input.price! };
    case "stop_limit":
      return { kind, trigger: input.stopPrice!, limit: input.price! };
    case "after_hours_close":
      return { kind, session: input.afterHours! };
    case "market":
    case "best_limit":
      return { kind };
  }
}
const validPrice = (price: number | undefined): price is number => price !== undefined && Number.isSafeInteger(price) && price > 0;

function kstClock(atMs: number): string {
  const kst = new Date(atMs + KST_OFFSET_MS);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(kst.getUTCHours())}:${two(kst.getUTCMinutes())}:${two(kst.getUTCSeconds())}`;
}

const kstDay = (atMs: number): string => new Date(atMs + KST_OFFSET_MS).toISOString().slice(0, 10);

const isoOfCompactDay = (day: string): string => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;

function profitRateCenti(holding: Holding): number | null {
  const cost = holding.averagePrice * holding.quantity;
  return cost > 0 ? Math.round((holding.profitWon * 10_000) / cost) : null;
}

export async function batchCommandId(batchId: string, orderNo: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${batchId}|${orderNo}`)));
  return `batch-${base64url(digest)}`;
}

const queryNoteKey = (call: GatewayCall): string | null =>
  "target" in call ? `${accountRefOf(call.target)}|${call.type}` : null;

const withoutNote = ({ note: _note, ...command }: NotedCommand): NotedCommand => command;

export class DirectOrders {
  private readonly signed = new Map<string, GatewayCommand>();
  private readonly mayHaveLeft = new Set<string>();
  private readonly openCache = new Map<string, OpenOrder[]>();
  private accounts: GatewayAccount[] = [];
  private readonly fallbackFunding = memoryFunding();

  constructor(private readonly deps: OrdersDeps) {}

  private async ask(call: GatewayCall): Promise<GatewayReply> {
    const outcome = await this.deps.gateway.call(call);
    const noteKey = queryNoteKey(call);
    const note = noteKey === null ? undefined : this.deps.queryNoteOf?.(noteKey);
    if (outcome.status === "err") throw new OrderRefused(outcome.error, note);
    if (call.type === "order" || isAccountCall(call)) useOutageStore.getState().noteServed();
    return outcome.reply;
  }

  private async askOrNetwork(call: GatewayCall): Promise<GatewayReply> {
    try {
      return await this.ask(call);
    } catch (error) {
      if (error instanceof OrderUnanswered) throw new ApiRequestError("network", error.message);
      throw error;
    }
  }

  private capabilitiesOfTarget(target: BrokerAccountRef): TradingCapabilities {
    return this.accounts.find((item) => accountRefOf(item.target) === accountRefOf(target))?.capabilities ?? capabilitiesOf(target.broker);
  }

  capabilitiesOf(accountRef: string): TradingCapabilities | null {
    const target = targetOf(accountRef);
    return target === null ? null : this.capabilitiesOfTarget(target);
  }

  private async target(account: string | null | undefined): Promise<BrokerAccountRef> {
    if (account) {
      const target = targetOf(account);
      if (!target) throw new ApiRequestError("bad_request", "계좌를 알 수 없습니다");
      return target;
    }
    if (this.accounts.length === 0) await this.status();
    const first = this.accounts[0];
    if (!first) throw new ApiRequestError("not_prepared", NOT_CONNECTED_TEXT, { reason: "not_connected" });
    return first.target;
  }

  async status(): Promise<OrdersStatus> {
    let reply: GatewayReply;
    try {
      reply = await this.askOrNetwork({ type: "accounts" });
    } catch (error) {
      if (error instanceof OrderRefused && error.error.code === "not_connected") {
        this.accounts = [];
        return { state: "off", accountRef: null, accountTail: null, message: NOT_CONNECTED_TEXT, accounts: [] };
      }
      throw error;
    }
    if (reply.type !== "accounts") throw new ApiRequestError("internal", "주문 서버 답이 계좌 목록이 아니다");
    this.accounts = reply.items;
    const state = reply.items.length > 0 ? "on" : "off";
    const accounts = reply.items.map((item) => ({ keyId: accountRefOf(item.target), broker: item.target.broker, alias: item.label, market: false, state, accountRef: accountRefOf(item.target), accountTail: userAccountTail(item.target.brokerAccount) }) as const);
    const first = accounts[0];
    return { state, accountRef: first?.accountRef ?? null, accountTail: first?.accountTail ?? null, message: first ? "" : NOT_CONNECTED_TEXT, accounts };
  }

  async checkAccount(keyId: string): Promise<OrdersAccountCheck> {
    await this.status();
    const found = this.accounts.find((item) => accountRefOf(item.target) === keyId);
    if (!found) throw new ApiRequestError("not_found", "주문 서버에서 이 계좌를 찾지 못했습니다");
    return { broker: found.target.broker, accountTail: userAccountTail(found.target.brokerAccount) };
  }

  async accountNumber(account: string | null): Promise<TradingAccountNumber> {
    return { accountNumber: (await this.target(account)).brokerAccount };
  }

  private async holding(holding: Holding): Promise<TradingHolding> {
    return {
      code: holding.symbol,
      name: await this.deps.nameOf(holding.symbol),
      quantity: holding.quantity,
      sellableQuantity: holding.sellableQuantity,
      averagePrice: holding.averagePrice,
      currentPrice: holding.currentPrice,
      evaluationProfit: holding.profitWon,
      profitRateCenti: profitRateCenti(holding),
    };
  }

  private async foldCreditHoldings(items: readonly Holding[]): Promise<TradingHolding[]> {
    const grouped = new Map<string, Holding[]>();
    for (const item of items) {
      const existing = grouped.get(item.symbol);
      if (existing) existing.push(item);
      else grouped.set(item.symbol, [item]);
    }
    return Promise.all([...grouped.values()].map(async (lots): Promise<TradingHolding> => {
      if (lots.length === 1) return this.holding(lots[0]!);
      const first = lots[0]!;
      const quantity = lots.reduce((sum, lot) => sum + lot.quantity, 0);
      const sellableQuantity = lots.reduce((sum, lot) => sum + lot.sellableQuantity, 0);
      const evaluationProfit = lots.reduce((sum, lot) => sum + lot.profitWon, 0);
      const totalCost = lots.reduce((sum, lot) => sum + lot.averagePrice * lot.quantity, 0);
      const averagePrice = quantity > 0 ? Math.round(totalCost / quantity) : first.averagePrice;
      return {
        code: first.symbol,
        name: await this.deps.nameOf(first.symbol),
        quantity,
        sellableQuantity,
        averagePrice,
        currentPrice: first.currentPrice,
        evaluationProfit,
        profitRateCenti: totalCost > 0 ? Math.round((evaluationProfit * 10_000) / totalCost) : null,
      };
    }));
  }

  async balance(account: string | null): Promise<TradingBalance> {
    const target = await this.target(account);
    const holdings = await this.askOrNetwork({ type: "holdings", target });
    const balance = await this.askOrNetwork({ type: "balance", target });
    if (holdings.type !== "holdings" || balance.type !== "balance") throw new ApiRequestError("internal", "주문 서버 답이 잔고가 아니다");
    const cashItems = holdings.items.filter((item) => !item.credit);
    const creditItems = holdings.items.filter((item) => item.credit);
    const [cashHoldings, creditHoldings] = await Promise.all([
      Promise.all(cashItems.map((item) => this.holding(item))),
      this.foldCreditHoldings(creditItems),
    ]);
    return {
      accountRef: accountRefOf(target),
      holdings: cashHoldings,
      creditHoldings,
      totalPurchase: balance.balance.purchaseWon,
      totalEvaluation: balance.balance.evaluationWon,
      totalProfit: balance.balance.profitWon,
      estimatedAsset: balance.balance.assetWon ?? null,
    };
  }

  private async fetchOpen(target: BrokerAccountRef): Promise<OpenOrder[]> {
    const reply = await this.askOrNetwork({ type: "open_orders", target });
    if (reply.type !== "open_orders") throw new ApiRequestError("internal", "주문 서버 답이 미체결이 아니다");
    this.openCache.set(accountRefOf(target), reply.items);
    return reply.items;
  }

  private async openRow(order: OpenOrder): Promise<TradingOpenOrder> {
    return {
      orderNo: order.orderNo,
      code: order.symbol,
      name: await this.deps.nameOf(order.symbol),
      side: order.side,
      quantity: order.quantity,
      price: limitPrice(order.price),
      openQuantity: order.remainingQuantity,
      status: "접수",
      orderedAt: kstClock(order.placedAtMs),
      originalOrderNo: null,
      venue: routeOfOrderVenue(order.route ?? "krx"),
      credit: order.credit,
      ...(order.price.kind === "after_hours_close" ? { afterHours: order.price.session } : {}),
      ...(order.price.kind === "stop_limit" ? { stopPrice: order.price.trigger } : {}),
    };
  }

  async openOrders(account: string | null): Promise<TradingOpenOrders> {
    const target = await this.target(account);
    const items = await this.fetchOpen(target);
    return { accountRef: accountRefOf(target), orders: await Promise.all(items.map((item) => this.openRow(item))) };
  }

  async executionHistory(account: string | null, [from, to]: readonly [string, string]): Promise<BrokerExecutionHistory> {
    const target = await this.target(account);
    const today = kstDay(this.deps.now());
    const last = to < today ? to : today;
    const { fills, past } = from <= last ? await this.fillsBetween(target, from, last) : { fills: [], past: { kind: "full" } as const };
    const days = await Promise.all(
      fills.map(async (day) => ({
        day: isoOfCompactDay(day.day),
        executions: await Promise.all(
          day.items.map((fill) => this.executionRow(fill)),
        ),
      })),
    );
    return { history: { accountRef: accountRefOf(target), today, from, to, days, pendingDays: 0 }, past };
  }

  private async fillsBetween(target: BrokerAccountRef, from: string, to: string): Promise<{ readonly fills: readonly FillDay[]; readonly past: BrokerPast }> {
    const compact = (day: string) => day.replaceAll("-", "");
    const reply = await this.askOrNetwork({ type: "fills_range", target, from: compact(from), to: compact(to) });
    if (reply.type !== "fills_range") throw new ApiRequestError("internal", "주문 서버 답이 기간 체결 내역이 아니다");
    return { fills: reply.days, past: reply.unserved === undefined ? { kind: "full" } : { kind: reply.unserved.type, day: isoOfCompactDay(reply.unserved.day) } };
  }

  async realizedSales(account: string | null, [from, to]: readonly [string, string]): Promise<readonly RealizedDaySale[]> {
    const target = await this.target(account);
    const reply = await this.askOrNetwork({ type: "realized_sales", target, from: from.replaceAll("-", ""), to: to.replaceAll("-", "") });
    if (reply.type !== "realized_sales") throw new ApiRequestError("internal", "주문 서버 답이 실현손익이 아니다");
    return Promise.all(
      reply.items.map(async (sale) => ({
        day: isoOfCompactDay(sale.day),
        code: sale.symbol,
        name: await this.deps.nameOf(sale.symbol),
        qty: sale.quantity,
        buyAmt: sale.buyWon,
        sellAmt: sale.sellWon,
        fee: sale.feeWon,
        tax: sale.taxWon,
      })),
    );
  }

  async orderEvents(account: string | null, day: string): Promise<readonly OrderEvent[]> {
    const target = await this.target(account);
    const reply = await this.askOrNetwork({ type: "order_events", target, day: day.replaceAll("-", "") });
    if (reply.type !== "order_events") throw new ApiRequestError("internal", "주문 서버 답이 주문 내역이 아니다");
    return reply.items;
  }

  private async executionRow({ orderNo, symbol, side, quantity, price, filledAtMs, venue, cost }: Fill): Promise<TradingExecution> {
    return { orderNo, code: symbol, name: await this.deps.nameOf(symbol), side, quantity, price, time: kstClock(filledAtMs), venue: routeOfOrderVenue(venue), ...(cost && { cost }) };
  }

  async executions(account: string | null): Promise<TradingExecutions> {
    const target = await this.target(account);
    const reply = await this.askOrNetwork({ type: "fills", target });
    if (reply.type !== "fills") throw new ApiRequestError("internal", "주문 서버 답이 체결 내역이 아니다");
    const executions = await Promise.all(reply.items.map((fill) => this.executionRow(fill)));
    return { accountRef: accountRefOf(target), day: kstDay(this.deps.now()), executions };
  }

  async orderable(account: string | null, code: string, side: OrderSide, price: number): Promise<TradingOrderable> {
    if (!Number.isInteger(price) || price <= 0) throw new ApiRequestError("bad_request", "가격은 0보다 커야 합니다");
    const target = await this.target(account);
    const reply = await this.askOrNetwork({ type: "buying_power", target, symbol: code, price });
    if (reply.type !== "buying_power") throw new ApiRequestError("internal", "주문 서버 답이 주문 가능 금액이 아니다");
    const power = reply.power;
    const rate = (centi: number | undefined) => (centi === undefined ? null : centi / 100);
    const figures = {
      cashAmount: power.cashWon,
      cashQuantity: power.cashQuantity,
      marginAmount: power.marginWon ?? null,
      marginQuantity: power.marginQuantity ?? null,
      accountRate: rate(power.accountRateCenti),
      appliedRate: rate(power.appliedRateCenti),
    };
    const limit = cashMarginLimit(figures);
    return {
      accountRef: accountRefOf(target),
      code,
      side,
      price,
      amount: limit.amount,
      quantity: limit.quantity,
      ...figures,
      deposit: power.depositWon ?? null,
      unpaid: power.unpaidWon,
      stockRate: rate(power.stockRateCenti),
    };
  }

  async creditOrderable(account: string | null, code: string, price: number): Promise<TradingCreditOrderable> {
    if (!Number.isInteger(price) || price <= 0) throw new ApiRequestError("bad_request", "가격은 0보다 커야 합니다");
    const target = await this.target(account);
    const reply = await this.askOrNetwork({ type: "credit_buying_power", target, symbol: code, price });
    if (reply.type !== "credit_buying_power") throw new ApiRequestError("internal", "주문 서버 답이 신용 주문 가능 금액이 아니다");
    const power = reply.power;
    return {
      accountRef: accountRefOf(target),
      code,
      price,
      eligible: power.eligible,
      amount: power.amountWon,
      quantity: power.quantity,
      depositRate: power.depositRateCenti === undefined ? null : power.depositRateCenti / 100,
      reason: power.reason ?? null,
    };
  }

  async funds(account: string | null): Promise<TradingFunds> {
    const target = await this.target(account);
    const reply = await this.askOrNetwork({ type: "funds", target });
    if (reply.type !== "funds") throw new ApiRequestError("internal", "주문 서버 답이 계좌 자금이 아니다");
    const { depositWon, nextDayDepositWon, settledDepositWon, withdrawableWon, loanWon, collateralRateCenti } = reply.funds;
    return {
      accountRef: accountRefOf(target),
      deposit: depositWon,
      nextDayDeposit: nextDayDepositWon,
      settledDeposit: settledDepositWon,
      withdrawable: withdrawableWon ?? null,
      loan: loanWon ?? null,
      collateralRate: collateralRateCenti === undefined ? null : collateralRateCenti / 100,
    };
  }

  funding(accountRef: string): OrderFunding {
    return this.fundingStore().load(accountRef);
  }

  setFunding(funding: OrderFunding, accountRef: string): OrderFunding {
    this.fundingStore().save(accountRef, funding);
    return funding;
  }

  subscribeFunding(listener: () => void): () => void {
    return this.fundingStore().subscribe(listener);
  }

  private fundingStore(): FundingStore {
    return this.deps.funding ?? this.fallbackFunding;
  }

  async commands(account: string | null): Promise<OrderCommands> {
    const target = await this.target(account);
    const ref = accountRefOf(target);
    return { accountRef: ref, blocked: this.blocked(ref, null), commands: this.settledCommands(ref) };
  }

  private engineRoute(target: BrokerAccountRef): boolean {
    return this.deps.fence?.engineRoute(target) ?? false;
  }

  private blocked(ref: string, commandId: string | null): boolean {
    const target = targetOf(ref);
    if (target !== null && this.deps.fence !== undefined && this.engineRoute(target)) return this.deps.fence.held(ref, commandId);
    return this.deps.commands.load(ref).some((command) => (command.kind === "buy" || command.kind === "sell") && command.state === "unknown" && !command.reconciled && command.commandId !== commandId);
  }

  private settledCommands(ref: string): NotedCommand[] {
    const stored = this.deps.commands.load(ref);
    const fence = this.deps.fence;
    if (fence === undefined) return stored;
    let changed = false;
    const settled = stored.map((command): NotedCommand => {
      if (command.state !== "unknown" && !command.reconciled) return command;
      const closed = fence.closedOf(command.commandId);
      if (closed === undefined) return command;
      if (command.reconciled) {
        if (closed.kind !== "placed" || closed.orderNo === null || (command.state === "accepted" && command.orderNo === closed.orderNo)) return command;
        changed = true;
        return withoutNote({ ...command, state: "accepted", reason: null, orderNo: closed.orderNo, updatedAt: Math.floor(this.deps.now() / 1000) });
      }
      changed = true;
      const updatedAt = Math.floor(this.deps.now() / 1000);
      return closed.kind === "not_placed" ? { ...command, state: "rejected", reason: null, orderNo: null, reconciled: true, updatedAt, note: NOT_PLACED_TEXT } : { ...command, state: "accepted", orderNo: closed.kind === "placed" ? closed.orderNo : null, reconciled: true, updatedAt };
    });
    if (changed) this.deps.commands.save(ref, settled);
    return settled;
  }

  async resolveUnresolved(key: string, orderNo: string | null): Promise<boolean> {
    const audit = this.deps.audit;
    if (audit === undefined) return false;
    const bind = this.deps.bind;
    try {
      const outcome = await confirmByUser({
        audit,
        sign: () => signResolution(this.deps.signer, key, orderNo, this.deps.now()),
        ...(bind === undefined ? {} : { bind: () => bind().then(() => true, () => false) }),
      });
      switch (outcome.kind) {
        case "failed":
          return false;
        case "gone":
          this.deps.fence?.ask(key);
          return true;
        case "recorded":
        case "conflict":
          this.deps.fence?.settled(key, outcome.result, outcome.ledger);
          return true;
      }
    } catch {
      return false;
    }
  }

  resolveOutside(key: string): Promise<boolean> {
    return this.resolveUnresolved(key, null);
  }

  private remember(command: NotedCommand): NotedCommand {
    const list = this.deps.commands.load(command.accountRef);
    const next = [command, ...list.filter((item) => item.commandId !== command.commandId)].slice(0, MAX_COMMANDS);
    this.deps.commands.save(command.accountRef, next);
    return command;
  }

  private async send(commandId: string, target: BrokerAccountRef, command: GatewayCommand, base: Omit<OrderCommand, "state" | "reason" | "orderNo" | "reconciled" | "createdAt" | "updatedAt" | "commandId" | "accountRef">, handOver?: PlaceHandOver, confirmHighValue = false): Promise<NotedCommand> {
    const at = Math.floor(this.deps.now() / 1000);
    const record = (state: OrderCommand["state"], reason: OrderRejectReason | null, orderNo: string | null, note?: string): NotedCommand => {
      if (state === "unknown" && command.type === "place" && this.engineRoute(target)) this.deps.fence?.ask(commandId);
      return this.remember({ commandId, accountRef: accountRefOf(target), ...base, state, reason, orderNo, reconciled: false, createdAt: at, updatedAt: at, ...(note === undefined ? {} : { note }) });
    };
    const resend = this.signed.has(commandId);
    if (!resend && handOver?.withdrawn()) return this.rejectNow(commandId, target, base, "not_sent");
    const first = this.signed.get(commandId) ?? command;
    this.signed.set(commandId, first);
    let outcome;
    try {
      const order = await signOrder(this.deps.signer, first, commandId, this.deps.now());
      if (!resend && handOver?.withdrawn()) {
        this.signed.delete(commandId);
        return this.rejectNow(commandId, target, base, "not_sent");
      }
      const answering = this.deps.gateway.call({ type: "order", order }, confirmHighValue ? { confirmHighValue: true } : undefined);
      handOver?.handedOver(() => this.deps.gateway.withdraw?.(commandId));
      outcome = await answering;
    } catch (error) {
      if (error instanceof OrderUnanswered) {
        if (!error.sent && !this.mayHaveLeft.has(commandId)) throw new OrderNotSent(error.message);
        this.mayHaveLeft.add(commandId);
        record("unknown", null, null);
        throw new ApiRequestError("network", error.message);
      }
      throw error;
    }
    const note = this.deps.noteOf?.(commandId);
    if (outcome.status === "ok") {
      useOutageStore.getState().noteServed();
      return record("accepted", null, outcome.reply.type === "order_accepted" ? outcome.reply.orderNo : null, note);
    }
    if (outcome.error.code === "unknown" || outcome.error.code === "idempotency_conflict") return record("unknown", null, null);
    return record("rejected", rejectReasonOf(outcome.error), null, note);
  }

  private rejectNow(commandId: string, target: BrokerAccountRef, base: Omit<OrderCommand, "state" | "reason" | "orderNo" | "reconciled" | "createdAt" | "updatedAt" | "commandId" | "accountRef">, reason: OrderRejectReason): NotedCommand {
    const at = Math.floor(this.deps.now() / 1000);
    return this.remember({ commandId, accountRef: accountRefOf(target), ...base, state: "rejected", reason, orderNo: null, reconciled: false, createdAt: at, updatedAt: at });
  }

  async place(input: OrderPlaceInput, handOver?: PlaceHandOver): Promise<NotedCommand> {
    const target = await this.target(input.account);
    const base = { kind: input.side, code: input.code, venue: input.venue, quantity: input.quantity, price: input.orderType === "limit" || input.orderType === "stop_limit" || input.orderType === undefined ? input.price ?? null : null, targetOrderNo: null } as const;
    if (this.blocked(accountRefOf(target), input.commandId)) return this.rejectNow(input.commandId, target, base, "unknown_pending");
    const kind: PriceKind = input.afterHours === undefined ? input.orderType ?? "limit" : "after_hours_close";
    const capabilities = this.capabilitiesOfTarget(target);
    if (!priceKindSupported(capabilities, kind) || !routeSupported(capabilities, input.venue ?? "krx")) return this.rejectNow(input.commandId, target, base, "invalid_order");
    if (input.funding === "credit" && !capabilities.credit) return this.rejectNow(input.commandId, target, base, "invalid_order");
    if ((kind === "limit" || kind === "stop_limit") && !validPrice(input.price)) return this.rejectNow(input.commandId, target, base, "invalid_order");
    if (kind === "stop_limit" ? !validPrice(input.stopPrice) : input.stopPrice !== undefined) return this.rejectNow(input.commandId, target, base, "invalid_order");
    const price = placePrice(kind, input);
    const funding = input.funding === undefined || input.funding === "cash" ? {} : { funding: input.funding };
    return this.send(input.commandId, target, { type: "place", target, symbol: input.code, side: input.side, venue: venueOf(input.venue), price, quantity: input.quantity, ...funding }, base, handOver, input.confirmHighValue);
  }

  private async openOrder(target: BrokerAccountRef, orderNo: string): Promise<OpenOrder | null> {
    const cached = this.openCache.get(accountRefOf(target))?.find((order) => order.orderNo === orderNo);
    if (cached) return cached;
    return (await this.fetchOpen(target)).find((order) => order.orderNo === orderNo) ?? null;
  }

  async modify(input: OrderModifyInput): Promise<NotedCommand> {
    const target = await this.target(input.account);
    const order = await this.openOrder(target, input.orderNo);
    const base = { kind: "modify", code: order?.symbol ?? null, venue: null, quantity: order?.remainingQuantity ?? null, price: input.price, targetOrderNo: input.orderNo } as const;
    if (!order) return this.rejectNow(input.commandId, target, base, "order_not_found");
    if (!validPrice(input.price) || !canAmend(this.capabilitiesOfTarget(target))) return this.rejectNow(input.commandId, target, base, "invalid_order");
    const stop = order.price.kind === "stop_limit";
    if (stop ? !validPrice(input.stopPrice) : input.stopPrice !== undefined) return this.rejectNow(input.commandId, target, base, "invalid_order");
    const price: OrderPrice = stop ? { kind: "stop_limit", trigger: input.stopPrice!, limit: input.price } : { kind: "limit", price: input.price };
    return this.send(input.commandId, target, { type: "amend", target, symbol: order.symbol, originalOrderNo: order.orderNo, price, quantity: order.remainingQuantity }, base, undefined, input.confirmHighValue);
  }

  async cancel(input: OrderCancelInput): Promise<NotedCommand> {
    const target = await this.target(input.account);
    const order = await this.openOrder(target, input.orderNo);
    if (!order) return this.rejectNow(input.commandId, target, { kind: "cancel", code: null, venue: null, quantity: null, price: null, targetOrderNo: input.orderNo }, "order_not_found");
    return this.cancelListed(input.commandId, target, order);
  }

  async cancelAccepted(input: AcceptedCancelInput): Promise<CancelBatchResult> {
    const target = await this.target(input.account);
    const command = await this.cancelListed(await batchCommandId(input.batchId, input.orderNo), target, { symbol: input.code, orderNo: input.orderNo, remainingQuantity: input.quantity });
    const ref = accountRefOf(target);
    return { accountRef: ref, blocked: this.blocked(ref, null), commands: [command], alreadyDone: await this.goneAmongRejected(target, [command]) };
  }

  private cancelListed(commandId: string, target: BrokerAccountRef, order: Pick<OpenOrder, "symbol" | "orderNo" | "remainingQuantity">): Promise<NotedCommand> {
    const base = { kind: "cancel", code: order.symbol, venue: null, quantity: order.remainingQuantity, price: null, targetOrderNo: order.orderNo } as const;
    return this.send(commandId, target, { type: "cancel", target, symbol: order.symbol, originalOrderNo: order.orderNo }, base);
  }

  async cancelBatch(input: CancelPricesInput, watch?: CancelBatchWatch): Promise<CancelBatchResult> {
    const target = await this.target(input.account);
    const matching = (await this.fetchOpen(target)).filter(
      (order) => order.symbol === input.code && order.price.kind !== "stop_limit" && input.prices.some((at) => at.side === order.side && at.price === limitPrice(order.price)) && (watch?.claim(order.orderNo) ?? true),
    );
    watch?.progress(null, 0, matching.length);
    let done = 0;
    const settled = await settleAtMost(matching, CANCELS_IN_FLIGHT, async (order) => {
      const command = await this.cancelListed(await batchCommandId(input.batchId, order.orderNo), target, order);
      done += 1;
      watch?.progress(command, done, matching.length);
      return command;
    });
    const commands = settled.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    const ref = accountRefOf(target);
    return { accountRef: ref, blocked: this.blocked(ref, null), commands, alreadyDone: await this.goneAmongRejected(target, commands) };
  }

  private goneAmongRejected(target: BrokerAccountRef, commands: readonly OrderCommand[]): Promise<readonly string[]> {
    return goneAmong(commands, async () => new Set((await this.fetchOpen(target)).map((order) => order.orderNo)));
  }

  async reconcile(account: string | null): Promise<OrderReconciliation> {
    const target = await this.target(account);
    const ref = accountRefOf(target);
    const open = await this.openOrders(ref);
    if (this.engineRoute(target)) return { accountRef: ref, cleared: 0, openOrders: open.orders, executions: [] };
    let cleared = 0;
    const list = this.deps.commands.load(ref).map((command) => {
      if (command.state !== "unknown" || command.reconciled) return command;
      cleared++;
      return { ...command, reconciled: true, updatedAt: Math.floor(this.deps.now() / 1000) };
    });
    this.deps.commands.save(ref, list);
    return { accountRef: ref, cleared, openOrders: open.orders, executions: [] };
  }
}
