import { useEffect, useRef } from "react";
import { vi } from "vitest";
import { ApiRequestError } from "../../api/http";
import type { ApiErrorBody } from "../../api/generated/ApiErrorBody";
import type { OrderCancelInput } from "../../api/generated/OrderCancelInput";
import type { OrderModifyInput } from "../../api/generated/OrderModifyInput";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { Broker } from "../../api/generated/Broker";
import type { AccountUpdate } from "../../api/generated/contract/AccountUpdate";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { SymbolDaySummary } from "../../api/generated/SymbolDaySummary";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import type { ExecutionForensics } from "../../api/generated/ExecutionForensics";
import type { ExpectedHistoryDay } from "../../api/generated/ExpectedHistoryDay";
import type { KiwoomKeyList } from "../../api/generated/KiwoomKeyList";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import type { Bar } from "../../api/generated/Bar";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import type { SystemSettings } from "../../api/generated/SystemSettings";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingCreditOrderable } from "../../api/generated/TradingCreditOrderable";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingFunds } from "../../api/generated/TradingFunds";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { type FundingStore, memoryFunding } from "../../orders/orders";
import { cashMarginLimit } from "../../orders/order/funds";
import * as ordersStart from "../../orders/start";
import * as accountUpdates from "../../orders/useAccountUpdates";
import { capabilitiesOf } from "../../orders/order/orderCapabilities";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { expectedHistoryStore, marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useUiStore } from "../../stores/ui";
import { errorResponse, installMockWebSocket, stubFetch, type MockSocketController } from "../../test/domHarness";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { cashBuyReserve } from "./cashBuyReserve";
import { pendingWrites } from "./pendingWrites";

export const ACCOUNT = "kiwoom:12345678";
export const CODE = "005930";
export const BASE = 70_000;
export const SETTINGS_CHART = SAVED_CHART_BASE_SETTINGS;

export const ORDER_BOOK: OrderBook = {
  symbol: CODE,
  asks: [
    { price: BASE + 100, quantity: 500 },
    { price: BASE + 200, quantity: 400 },
    { price: BASE + 300, quantity: 300 },
  ],
  bids: [
    { price: BASE, quantity: 600 },
    { price: BASE - 100, quantity: 500 },
    { price: BASE - 200, quantity: 400 },
  ],
  totalAskQuantity: 1200,
  totalBidQuantity: 1500,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: "10:00:00",
  expected: null,
};

export const connectedKiwoom = (env: "real" | "mock" = "real"): KiwoomLinkStatus => ({
  environment: env,
  keySource: "file",
  appKeyTail: "7Z2D",
  credentialId: "k1",
  state: "connected",
  problem: null,
  message: "연결됨",
  retryAt: null,
  needsAcknowledgement: false,
  step: "realtime",
  tokenExpiresAt: 1_800_000_000,
  realtimeRegistered: 1,
  symbolCount: 2500,
  registeredIp: null,
  atStart: null,
});

export const defaultOrdersStatus = (accounts?: OrdersAccount[]): OrdersStatus => ({
  state: "on",
  accountRef: ACCOUNT,
  accountTail: "12",
  message: "주문 사용이 켜져 있습니다",
  accounts: accounts ?? [
    { keyId: "k1", broker: "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: ACCOUNT, accountTail: "12" },
  ],
});

export const openOrder = (orderNo: string, side: "buy" | "sell", price: number, quantity: number, code = CODE, name = "삼성전자", credit = false): TradingOpenOrder => ({
  orderNo,
  code,
  name,
  side,
  price,
  quantity,
  openQuantity: quantity,
  status: "accepted",
  orderedAt: "093000",
  originalOrderNo: null,
  venue: "krx",
  credit,
});

export interface OrderTestEnv {
  readonly socket: MockSocketController;
  readonly api: ReturnType<typeof stubFetch>;
  holdings: TradingHolding[];
  creditHoldings: TradingHolding[];
  openOrders: TradingOpenOrder[];
  executions: TradingExecution[];
  orderable: Partial<TradingOrderable>;
  creditOrderable: Partial<TradingCreditOrderable>;
  buyableFailMessage: string | null;
  creditBuyableFailMessage: string | null;
  funds: Partial<TradingFunds>;
  fundsFailMessage: string | null;
  placeReply: Partial<OrderCommand & { note?: string }> | null;
  forensics: ExecutionForensics | null;
  daySummaryOpen: number | null;
  orderBook: OrderBook;
  quoteDepthPoints: QuoteDepthPoint[];
  krxBars: Bar[];
  krxClose: { readonly date: string | null; readonly price: number | null } | "error";
  blocked: boolean;
  accountNumberText: string | null;
  ordersStatus: OrdersStatus;
  customBalanceHandler: (() => Promise<Response | { status?: number; body?: unknown }> | { status?: number; body?: unknown }) | null;
  customOpenOrdersHandler: (() => Promise<Response | { status?: number; body?: unknown }> | { status?: number; body?: unknown }) | null;
  customPlaceHandler: ((req: Record<string, unknown>) => Promise<Response | { status?: number; body?: unknown }> | { status?: number; body?: unknown }) | null;
  customModifyHandler: (() => Promise<{ status?: number; body?: unknown }>) | null;
  expectedHistory: ExpectedHistoryDay | null;
  balanceCalls: () => number;
  fundsCalls: () => number;
  creditOrderableCalls: () => number;
  seenAccounts: () => readonly string[];
  statusCalls: () => number;
  commandCalls: (kind: "place" | "modify" | "cancel") => number;
  forensicsCalls: () => number;
  daySummaryCalls: (venue?: string) => number;
  quoteDepthCalls: () => number;
  barsCalls: () => number;
  krxCloseCalls: () => number;
  placedBodies: () => Record<string, unknown>[];
  fundingStore: FundingStore;
  emitAccountUpdate: (notice?: AccountUpdate) => void;
}

export function resetOrderStores(envType: "real" | "mock" = "real", accounts?: OrdersAccount[]) {
  pendingWrites.clear();
  cashBuyReserve.clear();
  expectedHistoryStore.clear();
  const link = connectedKiwoom(envType);
  const source: MarketSourceStatus = {
    broker: "kiwoom",
    keyId: "k1",
    alias: "주계좌",
    state: "connected",
    problem: null,
    step: "realtime",
    retryAt: null,
    features: ["quotes", "orderBook"],
    feedBroker: { broker: "kiwoom", rankingKinds: ["tradeAmount", "expected"], rankingChoices: [], overviewFeatures: [] },
  };
  useKiwoomLinkStore.setState({ kiwoom: link, status: link, source, pushes: 0, sourcePushes: 0 });
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
  useUiStore.setState({
    prefs: {
      ...DEFAULT_UI_PREFS,
      orderSettings: { ...DEFAULT_ORDER_SETTINGS },
      orderEntries: {},
    },
  });
  useLayoutStore.setState((s) => ({
    ...s,
    groupSymbols: { a: CODE },
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS_CHART },
        { id: windowId("order"), link: "a", kind: "order", venue: "krx" },
      ],
    },
  }));
  void accounts;
}

export function setupOrderEnv(opts: {
  environment?: "real" | "mock";
  ordersStatus?: OrdersStatus;
  holdings?: TradingHolding[];
  creditHoldings?: TradingHolding[];
  openOrders?: TradingOpenOrder[];
  executions?: TradingExecution[];
  funding?: OrderFunding;
  fundingStore?: FundingStore;
  orderable?: Partial<TradingOrderable>;
  marginRate?: number;
  creditOrderable?: Partial<TradingCreditOrderable>;
  forensics?: ExecutionForensics | null;
  nxtEnabled?: boolean;
  quotePrice?: number;
  priceLimits?: { readonly upperLimit: number; readonly lowerLimit: number };
} = {}): OrderTestEnv {
  resetOrderStores(opts.environment ?? "real", opts.ordersStatus?.accounts);
  const ordersStatus = opts.ordersStatus ?? defaultOrdersStatus();
  const placed: Record<string, unknown>[] = [];
  const fundingStore = opts.fundingStore ?? memoryFunding();
  if (opts.funding !== undefined) fundingStore.save(ordersStatus.accountRef ?? ACCOUNT, opts.funding);
  let seq = 1;

  const state: Omit<OrderTestEnv, "socket" | "api" | "balanceCalls" | "fundsCalls" | "creditOrderableCalls" | "seenAccounts" | "statusCalls" | "commandCalls" | "forensicsCalls" | "daySummaryCalls" | "quoteDepthCalls" | "barsCalls" | "krxCloseCalls" | "placedBodies" | "fundingStore" | "emitAccountUpdate"> = {
    holdings: opts.holdings ?? [],
    creditHoldings: opts.creditHoldings ?? [],
    openOrders: opts.openOrders ?? [],
    executions: opts.executions ?? [],
    orderable: opts.orderable ?? {},
    creditOrderable: opts.creditOrderable ?? {},
    buyableFailMessage: null,
    creditBuyableFailMessage: null,
    funds: {},
    fundsFailMessage: null,
    placeReply: null,
    forensics: opts.forensics ?? null,
    daySummaryOpen: 69_900,
    orderBook: ORDER_BOOK,
    quoteDepthPoints: [],
    krxBars: [],
    krxClose: { date: null, price: null },
    blocked: false,
    accountNumberText: "12345678",
    ordersStatus,
    customBalanceHandler: null,
    customOpenOrdersHandler: null,
    customPlaceHandler: null,
    customModifyHandler: null,
    expectedHistory: null,
  };

  const keys: KiwoomKeyList = {
    keys: [],
    limit: 5,
    ipHalt: null,
    keyFileProblem: null,
  };

  const sysSettings: SystemSettings = {
    environment: "real",
    bind: "127.0.0.1:8080",
    logFilter: "info",
    kiwoomTarget: { kind: "kiwoom", host: null },
    screenerUpdateOnStart: true,
    dbPath: "",
    screenerDbPath: "",
    financialDbPath: "",
    hogaDataDir: null,
    sharedDataDir: null,
    tokenPath: "",
    keyPath: "",
    lockPath: "",
    staticDir: "",
    serverVersion: "0.0.0",
  };

  const api = stubFetch(({ pathname, url }) => {
    if (pathname === "/api/collector/access") return { body: { access: "denied" } };
    if (pathname === "/api/system/settings") return { body: sysSettings };
    if (pathname === "/api/system/kiwoom/keys") return { body: keys };
    if (pathname.endsWith("/expected-history")) {
      const symbol = decodeURIComponent(pathname.split("/")[3] ?? CODE);
      return {
        body: state.expectedHistory ?? { symbol, day: "2026-11-09", asOf: 1_794_186_000, sessions: [] },
      };
    }
    if (pathname.endsWith("/order-book")) return { body: state.orderBook };
    if (pathname.endsWith("/quote-depth")) {
      return { body: { available: true, venue: url.searchParams.get("venue") ?? "combined", source: url.searchParams.get("source") ?? "priceMax", days: [], points: state.quoteDepthPoints } };
    }
    if (pathname === "/api/bars") {
      return { body: { symbol: CODE, venue: url.searchParams.get("venue"), period: url.searchParams.get("period"), bars: state.krxBars, current: null, nextBefore: null, seq: null } };
    }
    if (pathname.endsWith("/trades")) return { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } };
    if (pathname.endsWith("/krx-close")) {
      if (state.krxClose === "error") return errorResponse("종가 조회 실패", { status: 500, code: "internal" });
      const body: SymbolKrxClose = { symbol: CODE, date: state.krxClose.date, price: state.krxClose.price };
      return { body };
    }
    if (pathname.endsWith("/day-summary")) {
      const price = opts.quotePrice ?? BASE;
      const summary: SymbolDaySummary = {
        symbol: CODE,
        venue: (url.searchParams.get("venue") as SymbolDaySummary["venue"]) ?? "combined",
        price,
        open: state.daySummaryOpen ?? price,
        high: price + 500,
        low: price - 500,
        volume: 1_230_000,
        tradeValueWon: 86_000_000_000,
        previousClose: BASE,
        t: 1_794_186_000,
      };
      return { body: summary };
    }
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: opts.nxtEnabled ?? true, ...(opts.marginRate === undefined ? {} : { marginRate: opts.marginRate }) } };
    }
    if (pathname === `/api/symbols/${CODE}/fundamentals` && opts.priceLimits) {
      return {
        body: {
          symbol: CODE,
          upperLimit: opts.priceLimits.upperLimit,
          lowerLimit: opts.priceLimits.lowerLimit,
          marketCap: 82_400_000_000,
          listedShares: null,
          per: null,
          pbr: null,
          roe: null,
          eps: null,
          bps: null,
          foreignExhaustionRate: null,
          high52w: null,
          low52w: null,
        },
      };
    }
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });

  const resolveReply = async <T,>(raw: Response | { status?: number; body?: unknown }): Promise<T> => {
    const extractError = (value: unknown): Partial<ApiErrorBody> | undefined => {
      if (!value || typeof value !== "object") return undefined;
      const nested = (value as { readonly error?: Partial<ApiErrorBody> }).error;
      return nested ?? (value as Partial<ApiErrorBody>);
    };
    if (raw instanceof Response) {
      const body = await raw.json().catch(() => ({})) as unknown;
      if (!raw.ok) {
        const err = extractError(body);
        throw new ApiRequestError(err?.code ?? "internal", err?.message ?? "오류", { reason: err?.reason ?? null });
      }
      return body as T;
    }
    const status = raw.status ?? 200;
    if (status >= 400) {
      const err = extractError(raw.body);
      throw new ApiRequestError(err?.code ?? "internal", err?.message ?? "오류", { reason: err?.reason ?? null });
    }
    return raw.body as T;
  };

  let balanceCount = 0;
  let fundsCount = 0;
  let creditOrderableCount = 0;
  let statusCount = 0;
  const cmdCounts = { place: 0, modify: 0, cancel: 0 };
  const seenAccounts: string[] = [];
  const accountWatchers = new Set<(update: AccountUpdate) => void>();

  const runtime = {
    orders: {
      capabilitiesOf: (accountRef: string) => {
        const broker: Broker = state.ordersStatus.accounts.find((a) => a.accountRef === accountRef)?.broker ?? "kiwoom";
        return capabilitiesOf(broker);
      },
      status: async () => {
        statusCount += 1;
        return state.ordersStatus;
      },
      accountNumber: async () => {
        if (state.accountNumberText === null) throw new ApiRequestError("internal", "계좌번호 조회 실패");
        return { accountRef: ACCOUNT, accountNumber: state.accountNumberText };
      },
      balance: async (account: string | null) => {
        balanceCount += 1;
        seenAccounts.push(account ?? ACCOUNT);
        if (state.customBalanceHandler) return resolveReply<TradingBalance>(await state.customBalanceHandler());
        return { accountRef: account ?? ACCOUNT, holdings: state.holdings, creditHoldings: state.creditHoldings, totalPurchase: 0, totalEvaluation: 0, totalProfit: 0, estimatedAsset: null };
      },
      funds: async (account: string | null): Promise<TradingFunds> => {
        fundsCount += 1;
        if (state.fundsFailMessage) throw new ApiRequestError("internal", state.fundsFailMessage);
        return { accountRef: account ?? ACCOUNT, deposit: 520_000_000, nextDayDeposit: 520_000_000, settledDeposit: 500_000_000, withdrawable: 480_000_000, loan: 0, collateralRate: null, ...state.funds };
      },
      openOrders: async (account: string | null) => {
        seenAccounts.push(account ?? ACCOUNT);
        if (state.customOpenOrdersHandler) return resolveReply(await state.customOpenOrdersHandler());
        return { accountRef: account ?? ACCOUNT, orders: state.openOrders };
      },
      executions: async (account: string | null) => ({ accountRef: account ?? ACCOUNT, executions: state.executions }),
      commands: async (account: string | null) => ({ accountRef: account ?? ACCOUNT, blocked: state.blocked, commands: [] }),
      orderable: async (account: string | null, code: string, side: OrderSide, price: number): Promise<TradingOrderable> => {
        if (state.buyableFailMessage) throw new ApiRequestError("internal", state.buyableFailMessage);
        const cashAmount = state.orderable.cashAmount ?? 500_000_000;
        const marginAmount = state.orderable.marginAmount === undefined ? 1_500_000_000 : state.orderable.marginAmount;
        const accountRate = state.orderable.accountRate === undefined ? 40 : state.orderable.accountRate;
        const figures = {
          cashAmount,
          cashQuantity: Math.floor(cashAmount / Math.max(1, price)),
          marginAmount,
          marginQuantity: marginAmount === null ? null : Math.floor(marginAmount / Math.max(1, price)),
          accountRate,
          appliedRate: accountRate ?? 100,
        };
        const limit = cashMarginLimit(figures);
        return {
          accountRef: account ?? ACCOUNT,
          code,
          side,
          price,
          amount: limit.amount,
          quantity: limit.quantity,
          ...figures,
          deposit: 520_000_000,
          unpaid: 0,
          stockRate: 100,
          ...state.orderable,
        };
      },
      creditOrderable: async (account: string | null, code: string, price: number): Promise<TradingCreditOrderable> => {
        creditOrderableCount += 1;
        if (state.creditBuyableFailMessage) throw new ApiRequestError("kiwoom_unavailable", state.creditBuyableFailMessage);
        const amount = state.creditOrderable.amount ?? 1_000_000_000;
        return {
          accountRef: account ?? ACCOUNT,
          code,
          price,
          eligible: true,
          amount,
          quantity: Math.floor(amount / Math.max(1, price)),
          depositRate: 45,
          reason: null,
          ...state.creditOrderable,
        };
      },
      funding: (accountRef: string) => fundingStore.load(accountRef),
      setFunding: (funding: OrderFunding, accountRef: string) => {
        fundingStore.save(accountRef, funding);
        return funding;
      },
      subscribeFunding: (listener: () => void) => fundingStore.subscribe(listener),
      place: async (req: OrderPlaceInput) => {
        cmdCounts.place += 1;
        const rawReq = req as unknown as Record<string, unknown>;
        placed.push(rawReq);
        if (state.customPlaceHandler) return resolveReply<OrderCommand>(await state.customPlaceHandler(rawReq));
        return {
          commandId: req.commandId ?? `cmd-${seq++}`,
          accountRef: req.account ?? ACCOUNT,
          kind: req.side,
          code: req.code,
          venue: req.venue,
          quantity: req.quantity,
          price: req.price,
          targetOrderNo: null,
          state: "accepted",
          reason: null,
          orderNo: `ord-${seq}`,
          reconciled: false,
          createdAt: 1_794_186_000,
          updatedAt: 1_794_186_000,
          ...state.placeReply,
        };
      },
      modify: async (req: OrderModifyInput) => {
        cmdCounts.modify += 1;
        if (state.customModifyHandler) return resolveReply<OrderCommand>(await state.customModifyHandler());
        return {
          commandId: req.commandId,
          accountRef: req.account ?? ACCOUNT,
          kind: "modify",
          code: CODE,
          venue: "krx",
          quantity: 1,
          price: req.price,
          targetOrderNo: req.orderNo,
          state: "accepted",
          reason: null,
          orderNo: null,
          reconciled: false,
          createdAt: 1_794_186_000,
          updatedAt: 1_794_186_000,
        };
      },
      cancel: async (req: OrderCancelInput) => {
        cmdCounts.cancel += 1;
        return {
          commandId: req.commandId,
          accountRef: req.account ?? ACCOUNT,
          kind: "cancel",
          code: CODE,
          venue: "krx",
          quantity: 1,
          price: BASE,
          targetOrderNo: req.orderNo,
          state: "accepted",
          reason: null,
          orderNo: null,
          reconciled: false,
          createdAt: 1_794_186_000,
          updatedAt: 1_794_186_000,
        };
      },
      cancelAccepted: async (input: { readonly account?: string; readonly batchId: string; readonly orderNo: string }) => {
        cmdCounts.cancel += 1;
        const command: OrderCommand = {
          commandId: `${input.batchId}|${input.orderNo}`,
          accountRef: input.account ?? ACCOUNT,
          kind: "cancel",
          code: CODE,
          venue: "krx",
          quantity: 1,
          price: BASE,
          targetOrderNo: input.orderNo,
          state: "accepted",
          reason: null,
          orderNo: null,
          reconciled: false,
          createdAt: 1_794_186_000,
          updatedAt: 1_794_186_000,
        };
        return { accountRef: command.accountRef, blocked: false, commands: [command], alreadyDone: [] };
      },
      cancelBatch: async (input: { readonly account?: string }) => ({ accountRef: input.account ?? ACCOUNT, blocked: false, commands: [], alreadyDone: [] }),
      reconcile: async (account: string | null) => ({ accountRef: account ?? ACCOUNT, cleared: 1, openOrders: state.openOrders, executions: [] }),
    },
  } as unknown as ordersStart.OrdersRuntime;

  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue(runtime);
  vi.spyOn(accountUpdates, "useAccountUpdates").mockImplementation((account, onUpdate) => {
    const latest = useRef(onUpdate);
    latest.current = onUpdate;
    useEffect(() => {
      if (account === null) return;
      const hear = (update: AccountUpdate) => latest.current(update);
      accountWatchers.add(hear);
      return () => void accountWatchers.delete(hear);
    }, [account]);
  });

  const socket = installMockWebSocket(marketSocket);

  return Object.assign(state, {
    socket,
    api,
    balanceCalls: () => balanceCount,
    fundsCalls: () => fundsCount,
    creditOrderableCalls: () => creditOrderableCount,
    seenAccounts: () => seenAccounts,
    statusCalls: () => statusCount,
    commandCalls: (kind: "place" | "modify" | "cancel") => cmdCounts[kind],
    forensicsCalls: () => 0,
    daySummaryCalls: (venue?: string) =>
      api.calls.filter((c) => c.pathname.endsWith("/day-summary") && (venue === undefined || c.url.searchParams.get("venue") === venue)).length,
    quoteDepthCalls: () => api.calls.filter((c) => c.pathname.endsWith("/quote-depth")).length,
    barsCalls: () => api.calls.filter((c) => c.pathname === "/api/bars").length,
    krxCloseCalls: () => api.calls.filter((c) => c.pathname.endsWith("/krx-close")).length,
    placedBodies: () => placed,
    fundingStore,
    emitAccountUpdate: (notice: AccountUpdate = { type: "balance_changed" }) => {
      for (const listener of [...accountWatchers]) listener(notice);
    },
  });
}
