import type { BrowserContext, Locator, Page } from "@playwright/test";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { FeedKind } from "../src/api/generated/FeedKind";
import type { FeedTrade } from "../src/api/generated/FeedTrade";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderCommand } from "../src/api/generated/OrderCommand";
import type { OrdersAccount } from "../src/api/generated/OrdersAccount";
import type { OrderSide } from "../src/api/generated/OrderSide";
import type { TradingOpenOrder } from "../src/api/generated/TradingOpenOrder";
import type { TradingExecution } from "../src/api/generated/TradingExecution";
import type { TradingOrderable } from "../src/api/generated/TradingOrderable";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import type { Venue } from "../src/api/generated/Venue";
import type { ViState } from "../src/api/generated/ViState";
import type { BookState } from "../src/api/generated/contract/BookState";
import type { OrderFunding } from "../src/api/generated/contract/OrderFunding";
import type { TradePrint } from "../src/api/generated/contract/TradePrint";
import type { ViRow } from "../src/api/generated/contract/ViRow";
import { VI_STREAM_SYMBOL } from "../src/feed/frame";
import type { StreamRef } from "../src/feed/protocol";
import { DEFAULT_ORDER_SETTINGS, type LadderSpacing } from "../src/layout/windows/orderSettings";
import { densityStep } from "../src/persist/density";
import { type HeldAuditCall, type KeyOwnerDesk, type OrderAuditDesk, seedVaultKeys as seedVaultStorage, sendTo, showDirectMeta, test as directAppTest, type VaultSeedKey } from "./fixtures/direct-app";
import type { FakeFeedHub } from "./fixtures/feed-hub";
import { ACK_OK, afterHoursFrame, type ApiAnswer, type ApiRequest, NXT_UNORDERABLE, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { daySummaryOf } from "./fixtures/scenario";
import type { SyntheticGateway } from "./fixtures/vault";
import { ACCOUNT as ENGINE_ACCOUNT, KEY_ONE, KEY_TWO } from "./fixtures/vault-engine";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect } from "./harness";

export const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
export const CODE = "005930";
export const ACCOUNT = "synthetic-account";
const HISTORY_LIMIT = JSON.stringify({ return_code: 20, return_msg: "[2000](500001:합성 사유)" });
export const DIRECT_ACCOUNT_REF = `kiwoom:${ENGINE_ACCOUNT}`;
export const DIRECT_SECOND_ACCOUNT_REF = `kiwoom:${ENGINE_ACCOUNT.slice(0, 6)}05${ENGINE_ACCOUNT.slice(8)}`;
export const BASE = 70_000;
export const FUNDAMENTAL_FIGURES = { marketCap: 82_400_000_000, listedShares: null, per: 14.21, pbr: 1.1, roe: null, eps: null, bps: null, foreignExhaustionRate: 54.12, high52w: 88_000, low52w: 51_000 };

export const INFO_PAGE_1 = ["시가", "고가", "저가", "KRX종가", "기준가", "거래량", "거래대금"];
export const INFO_PAGE_2 = ["상한가", "하한가", "상승VI", "하락VI", "시가총액"];
export const INFO_PAGE_2_VALUES = ["91,000", "49,000", "76,900", "62,900", "824억"];
export const infoLabels = (page: Page): Locator => page.getByTestId("ladder-info").locator(":scope > span:first-child");
export const infoValues = (page: Page): Locator => page.getByTestId("ladder-info").locator(":scope > b");
export const infoRowTops = (page: Page): Promise<number[]> => page.getByTestId("ladder-info").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().top));
export const infoCard = (page: Page): Locator => page.getByTestId("ladder-info-card");
export const infoFlip = (page: Page): Locator => infoCard(page).getByRole("button", { name: /^(시세|종목) 정보 보기$/ });
export const infoDots = (page: Page): Locator => infoFlip(page).locator(".mw-card-dots i");

export type Write = { path: string; body: Record<string, unknown>; header: string | undefined; account: string | null };

export type CreditHoldingFixture = TradingHolding & { readonly loanDate?: string };

export interface CreditOrderableFixture {
  readonly depositRate?: number;
  readonly amount?: number;
  readonly quantity?: number;
  readonly eligible?: boolean;
  readonly eligibleText?: string;
  readonly failure?: { readonly status?: number; readonly returnCode?: number; readonly returnMsg: string };
}

export interface KiwoomOrderCall {
  readonly apiId: string;
  readonly path: string;
  readonly account: string;
  readonly body: Record<string, string>;
}

export interface AccountData {
  open: TradingOpenOrder[];
  holdings: TradingHolding[];
  creditHoldings?: CreditHoldingFixture[];
  executions: TradingExecution[];
  history?: Record<string, TradingExecution[]>;
  orderable: Partial<TradingOrderable>;
  creditOrderable?: CreditOrderableFixture;
}

export type Seen = { path: string; account: string | null };

export type KiwoomRow = Readonly<Record<string, string>>;

const ORDER_ROWS_QUERY = "1";

export interface Api {
  open: TradingOpenOrder[];
  openOrdersFail?: boolean;
  blocked: boolean;
  writes: Write[];
  kiwoomOrders: KiwoomOrderCall[];
  placeReply: Partial<OrderCommand>;
  cancelFailure?: { readonly status?: number; readonly returnCode?: number; readonly returnMsg: string };
  batchFailures: number;
  onModify?: (request: { orderNo: string; price: number; quantity: number }) => Partial<OrderCommand> | void;
  holdings: TradingHolding[];
  creditHoldings: CreditHoldingFixture[];
  balanceTotals?: { totalPurchase: number; totalEvaluation: number; totalProfit: number; asset?: number };
  funds: { d1: number; d2: number; withdrawable: number; loan: number; collateralRate: string };
  fundsFail?: boolean;
  orderableQueries: string[];
  buyableFailure: { status: number; body: unknown } | null;
  funding?: OrderFunding;
  quotePrice?: number;
  orderable: Partial<TradingOrderable>;
  creditOrderable: CreditOrderableFixture;
  executions: TradingExecution[];
  history?: Record<string, TradingExecution[]>;
  failingDays?: readonly string[];
  servedFrom?: string;
  orderRows?: Record<string, readonly KiwoomRow[]>;
  dayFills?: Record<string, readonly KiwoomRow[]>;
  accounts: Record<string, AccountData>;
  seen: Seen[];
}

export const HELD: TradingHolding = { code: CODE, name: "삼성전자", quantity: 100_000, sellableQuantity: 100_000, averagePrice: 70_040, currentPrice: BASE, evaluationProfit: 0, profitRateCenti: 0 };

export const win = (page: Page) => page.getByTestId("order-window");

export async function pickLadderSpacing(scope: Locator, spacing: LadderSpacing): Promise<void> {
  const group = scope.getByRole("group", { name: "호가 간격", exact: true });
  if (spacing === "auto") return group.getByRole("button", { name: "목록 밀도 따름", exact: true }).click();
  const fixed = group.getByRole("button", { name: "따로 고정", exact: true });
  if ((await fixed.getAttribute("aria-pressed")) !== "true") await fixed.click();
  await scope.getByRole("slider", { name: "호가 간격 단계", exact: true }).fill(String(densityStep(spacing)));
}
export async function orderConnected(page: Page): Promise<void> {
  await expect(win(page)).toBeVisible();
  await expect(win(page)).not.toHaveAttribute("data-keyless");
}
export const status = (page: Page) => page.getByTestId("order-status");
export const cellAt = (page: Page, side: OrderSide, price: number): Locator => page.locator(`[data-order-cell][data-side="${side}"][data-price="${price}"]`);
export const chipAt = (page: Page, side: OrderSide, price: number): Locator => cellAt(page, side, price).getByTestId("order-chip");
export const writesTo = (api: Api, name: string): Write[] => api.writes.filter((w) => w.path === `/api/trading/commands/${name}`);

export const openOrder = (orderNo: string, side: OrderSide, price: number, openQuantity: number, credit = false): TradingOpenOrder => ({
  orderNo, code: CODE, name: "삼성전자", side, quantity: openQuantity, price, openQuantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx", credit,
});

export function engineClockRateOn(scenario: Scenario, rate: number): void {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  rig.gateway.engineClockRate = rate;
}

export function krxCloseOn(scenario: Scenario, price: number): void {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  const day = new Date(scenario.now + 9 * 3_600_000).toISOString().slice(0, 10).replaceAll("-", "");
  const inner = rig.kiwoom.apiAnswer;
  rig.kiwoom.apiAnswer = async (request: ApiRequest): Promise<ApiAnswer | undefined> => {
    if (request.apiId === "ka11081") return { body: JSON.stringify({ return_code: 0, return_msg: "", result_list: [{ dt: day, cur_prc: String(price) }] }) };
    return inner?.(request);
  };
}

export const afterHoursOrder = (orderNo: string, side: OrderSide, session: "pre" | "post", openQuantity: number): TradingOpenOrder =>
  ({ ...openOrder(orderNo, side, 0, openQuantity), afterHours: session });

export const commandOf = (kind: OrderCommand["kind"], patch: Partial<OrderCommand> = {}): OrderCommand => ({
  commandId: "cmd-synthetic-0001", accountRef: ACCOUNT, kind, code: CODE, venue: "krx", quantity: 10, price: BASE, targetOrderNo: null, state: "accepted", reason: null, orderNo: "0000099", reconciled: false, createdAt: 1, updatedAt: 1, ...patch,
});

export function pinQuote(scenario: Scenario, symbol: string, price: number, change = 0, priceByVenue: Partial<Record<Venue, number>> = {}): void {
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const query = new URL(request.url()).searchParams;
    const venue = (query.get("venue") ?? "combined") as Venue;
    return { body: (query.get("symbols") ?? "").split(",").flatMap((code) => {
      const quote = scenario.market.quote(code, venue);
      return quote ? [code === symbol ? { ...quote, price: priceByVenue[venue] ?? price, change } : quote] : [];
    }) };
  });
  pinDaySummary(scenario, symbol, price, change, priceByVenue);
}

function pinDaySummary(scenario: Scenario, symbol: string, price: number, change: number, priceByVenue: Partial<Record<Venue, number>>): void {
  scenario.on((url) => url.pathname === `/api/symbols/${symbol}/day-summary`, (request) => {
    const venue = (new URL(request.url()).searchParams.get("venue") ?? "combined") as Venue;
    const quote = scenario.market.quote(symbol, venue);
    return { body: quote ? daySummaryOf({ ...quote, price: priceByVenue[venue] ?? price, change }) : null };
  });
}

export function venueScene(scenario: Scenario, basePerVenue: Partial<Record<Venue, number>>, change = 0): void {
  pinQuote(scenario, CODE, BASE, change, basePerVenue);
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/order-book`, (request) => ({ body: snapshot(basePerVenue[(new URL(request.url()).searchParams.get("venue") ?? "combined") as Venue] ?? BASE) }));
}

export function nxtTraded(scenario: Scenario, nxtEnabled: boolean): void {
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled } });
}

export const feedSubscriptions = (scenario: Scenario, kind: FeedKind, venue: Venue) =>
  scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === kind && m.symbol === CODE && m.venue === venue);

export const requestedVenues = (scenario: Scenario, path: string): (string | null)[] =>
  scenario.requests.map((request) => new URL(request.url())).filter((url) => url.pathname === path).map((url) => url.searchParams.get("venue"));

export const MARKET_KEY = "k1";
export const SECOND_ACCOUNT = "synthetic-account-b";

export const otherAccount = (patch: Partial<OrdersAccount> = {}): OrdersAccount => ({ keyId: "k2", broker: "kiwoom", alias: "위탁 2", market: false, state: "on", accountRef: SECOND_ACCOUNT, accountTail: "05", ...patch });

export const KIS_ACCOUNT = "synthetic-account-kis";

export const kisAccount = (patch: Partial<OrdersAccount> = {}): OrdersAccount => ({ keyId: "kis1", broker: "kis", alias: "한투 1", market: false, state: "on", accountRef: KIS_ACCOUNT, accountTail: "34", ...patch });

export interface HeldOrderAction {
  readonly received: Promise<unknown>;
  reply(response: { readonly status?: number; readonly body: unknown }): void;
}

export interface HeldFillDay {
  readonly received: Promise<void>;
  release(): void;
  fail(): void;
}

interface FillGate {
  resolveReceived(): void;
  readonly verdict: Promise<"release" | "fail">;
}

interface PendingKiwoomHold {
  resolveReceived(): void;
  readonly replyPromise: Promise<ApiAnswer>;
  resolveReply(answer: ApiAnswer): void;
}

interface DirectRig {
  readonly context: BrowserContext;
  readonly kiwoom: SyntheticKiwoom;
  readonly gateway: SyntheticGateway;
  readonly hub: FakeFeedHub;
  readonly owners: KeyOwnerDesk;
  readonly audits: OrderAuditDesk;
  readonly seededKeys: Set<string>;
  readonly keyAccounts: Record<string, string>;
  readonly desiredAccounts: Record<string, { label: string; accountNo: string }>;
  firstKeyLabel?: string;
  readonly heldWrites: Map<string, PendingKiwoomHold[]>;
  readonly heldOpenOrders: PendingKiwoomHold[];
  readonly fillGates: Map<string, FillGate>;
  readonly lastOrderByNo: Map<string, TradingOpenOrder>;
  readonly subToStream: Map<string, StreamRef>;
  readonly recordedSubs: Set<string>;
  readonly pendingAfterHours: Map<string, string>;
  ordersEnabled: boolean;
  api: Api | null;
}

const directRigs = new WeakMap<Scenario, DirectRig>();

const toKstHhmmss = (unixSec: number): string => new Date((unixSec + 9 * 3600) * 1000).toISOString().slice(11, 19).replaceAll(":", "");

const toViRow = (state: ViState): ViRow => ({
  code: state.symbol,
  market: state.market,
  active: state.active,
  direction: state.direction,
  triggerPrice: state.triggerPrice,
  base: state.base,
  triggeredAtMs: state.triggeredAt === null ? null : state.triggeredAt * 1000,
  releasedAtMs: state.releasedAt === null ? null : state.releasedAt * 1000,
});

const toBookState = (book: FeedBook): BookState => ({
  atMs: book.t * 1000,
  asks: book.asks.filter((level): level is NonNullable<typeof level> => level !== null).map((level) => ({ price: level.price, quantity: level.qty })),
  bids: book.bids.filter((level): level is NonNullable<typeof level> => level !== null).map((level) => ({ price: level.price, quantity: level.qty })),
  totalAskQuantity: book.totalAskQty,
  totalBidQuantity: book.totalBidQty,
  expected: book.expected ? { price: book.expected.price, quantity: book.expected.qty } : null,
});

const toTradePrint = (trade: FeedTrade): TradePrint => ({
  atMs: trade.t * 1000,
  price: trade.price,
  quantity: Math.abs(trade.qty),
  side: trade.qty > 0 ? "buy" : trade.qty < 0 ? "sell" : "unknown",
  venue: trade.venue === "krx" || trade.venue === "nxt" ? trade.venue : "unknown",
});

const EXCHANGE_BOOK_FIDS = {
  krx: { ask: 6043, bid: 6053, totalAsk: "6064", totalBid: "6065" },
  nxt: { ask: 6065, bid: 6075, totalAsk: "6086", totalBid: "6087" },
} as const;

function toKiwoomBookMessage(symbol: string, book: FeedBook, venue: Venue): string {
  const values: Record<string, string> = {
    "21": toKstHhmmss(book.t),
    "121": String(book.totalAskQty),
    "125": String(book.totalBidQty),
  };
  if (book.expected) {
    values["23"] = String(book.expected.price);
    values["24"] = String(book.expected.qty);
  }
  for (let depth = 1; depth <= 10; depth += 1) {
    const ask = book.asks[depth - 1];
    const bid = book.bids[depth - 1];
    values[String(40 + depth)] = ask ? `+${ask.price}` : "0";
    values[String(60 + depth)] = ask ? String(ask.qty) : "0";
    values[String(50 + depth)] = bid ? `-${bid.price}` : "0";
    values[String(70 + depth)] = bid ? String(bid.qty) : "0";
  }
  if (venue !== "combined") {
    for (const exchange of ["krx", "nxt"] as const) {
      const fids = EXCHANGE_BOOK_FIDS[exchange];
      const quantity = (value: number | undefined) => (exchange === venue ? String(value ?? 0) : "0");
      for (let depth = 1; depth <= 10; depth += 1) {
        values[String(fids.ask + depth)] = quantity(book.asks[depth - 1]?.qty);
        values[String(fids.bid + depth)] = quantity(book.bids[depth - 1]?.qty);
      }
      values[fids.totalAsk] = quantity(book.totalAskQty);
      values[fids.totalBid] = quantity(book.totalBidQty);
    }
  }
  return JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item: `${symbol}_AL`, values }] });
}

function toKiwoomTradeMessage(symbol: string, trade: FeedTrade): string {
  const sign = trade.qty >= 0 ? "+" : "-";
  return JSON.stringify({
    trnm: "REAL",
    data: [{
      type: "0B",
      item: `${symbol}_AL`,
      values: {
        "20": toKstHhmmss(trade.t),
        "10": `+${trade.price}`,
        "15": `${sign}${Math.abs(trade.qty)}`,
        "13": "1000",
        "11": "0",
        "9081": trade.venue === "nxt" ? "NXT" : "KRX",
      },
    }],
  });
}

function bridgeScenarioLive(rig: DirectRig, scenario: Scenario): void {
  const recordSubscribe = (kind: FeedKind, venue: Venue, symbol: string): void => {
    const sub = `${kind}:${venue}:${symbol}`;
    rig.subToStream.set(sub, { channel: kind as StreamRef["channel"], venue, symbol });
    if (rig.recordedSubs.has(sub)) return;
    rig.recordedSubs.add(sub);
    scenario.live.messages.push({ type: "subscribe_feed", sub, kind, symbol, venue });
  };
  const recordUnsubscribe = (sub: string): void => {
    if (!rig.recordedSubs.has(sub)) return;
    rig.recordedSubs.delete(sub);
    scenario.live.messages.push({ type: "unsubscribe", sub });
  };
  const kiwoomCarries = (kind: "book" | "trades", venue: Venue, symbol: string): boolean =>
    (kind === "book" || venue === "combined")
    && rig.kiwoom.liveSockets().some((s) => rig.kiwoom.registered(s).includes(`${kind === "book" ? "0D" : "0B"}:${symbol}_AL`));
  rig.context.on("request", (request) => {
    const url = new URL(request.url());
    const symbol = /^\/api\/symbols\/([^/]+)\/order-book$/.exec(url.pathname)?.[1];
    const venue = url.searchParams.get("venue");
    if (symbol === undefined || (venue !== "krx" && venue !== "nxt") || !kiwoomCarries("book", venue, symbol)) return;
    recordUnsubscribe(`book:${venue}:${symbol}`);
    recordSubscribe("book", venue, symbol);
  });
  rig.hub.onClientMessage = (message) => {
    if (message.channel !== "book" && message.channel !== "trades" && message.channel !== "program" && message.channel !== "brokers") return;
    const sub = `${message.channel}:${message.venue}:${message.symbol}`;
    if (message.type === "subscribe") {
      recordSubscribe(message.channel, message.venue, message.symbol);
      return;
    }
    const stillOnKiwoom = (message.channel === "book" || message.channel === "trades") && kiwoomCarries(message.channel, message.venue, message.symbol);
    if (!stillOnKiwoom) recordUnsubscribe(sub);
  };
  rig.kiwoom.onWsMessage = (message) => {
    const trnm = message.trnm;
    if (trnm !== "REG" && trnm !== "REMOVE") return;
    const entries = (message.data as { type?: string[]; item?: string[] }[] | undefined) ?? [];
    for (const entry of entries) {
      const types = entry.type ?? [];
      const items = entry.item ?? [];
      for (const item of items) {
        if (!item.endsWith("_AL")) continue;
        const symbol = item.slice(0, -3);
        for (const realType of types) {
          if (realType === "0E" && trnm === "REG") {
            const pending = rig.pendingAfterHours.get(symbol);
            if (pending !== undefined) {
              rig.pendingAfterHours.delete(symbol);
              sendTo(rig.kiwoom, KEY_ONE.appKey, pending);
            }
            continue;
          }
          const kind: FeedKind | null = realType === "0D" ? "book" : realType === "0B" ? "trades" : null;
          if (!kind) continue;
          const sub = `${kind}:combined:${symbol}`;
          if (trnm === "REG") {
            recordSubscribe(kind, "combined", symbol);
          } else {
            const hubKey = `${kind}|combined|${symbol}`;
            const onHub = rig.hub.open().some((conn) => conn.streams.has(hubKey));
            if (!onHub) recordUnsubscribe(sub);
            if (kind === "book") for (const venue of ["krx", "nxt"]) recordUnsubscribe(`book:${venue}:${symbol}`);
          }
        }
      }
    }
  };
  const rawEmit = scenario.live.emit.bind(scenario.live);
  scenario.live.emit = (frame) => {
    if (frame.type === "vi_snapshot") {
      rig.hub.push({ channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL }, { channel: "vi", data: { reset: true, rows: frame.states.map(toViRow) } });
      return;
    }
    if (frame.type === "vi_update") {
      rig.hub.push({ channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL }, { channel: "vi", data: { reset: false, rows: [toViRow(frame.state)] } });
      return;
    }
    if (frame.type === "feed_after_hours") {
      const stream = rig.subToStream.get(frame.sub);
      if (!stream) {
        rawEmit(frame);
        return;
      }
      rig.hub.push(
        { channel: "after_hours", venue: "combined", symbol: stream.symbol },
        { channel: "after_hours", data: { atMs: frame.totals.t * 1000, totalAsk: frame.totals.askQty, totalBid: frame.totals.bidQty } },
      );
      const kiwoomFrame = afterHoursFrame(stream.symbol, toKstHhmmss(frame.totals.t), frame.totals.askQty, frame.totals.bidQty);
      if (rig.kiwoom.liveSockets().some((s) => rig.kiwoom.registered(s).includes(`0E:${stream.symbol}_AL`))) sendTo(rig.kiwoom, KEY_ONE.appKey, kiwoomFrame);
      else rig.pendingAfterHours.set(stream.symbol, kiwoomFrame);
      return;
    }
    if (frame.type === "feed_book") {
      const stream = rig.subToStream.get(frame.sub);
      if (!stream) {
        rawEmit(frame);
        return;
      }
      const key = `${stream.channel}|${stream.venue}|${stream.symbol}`;
      if (rig.hub.open().some((conn) => conn.streams.has(key))) {
        rig.hub.push(stream, { channel: "book", data: toBookState(frame.book) });
      }
      if (kiwoomCarries("book", stream.venue, stream.symbol)) sendTo(rig.kiwoom, KEY_ONE.appKey, toKiwoomBookMessage(stream.symbol, frame.book, stream.venue));
      return;
    }
    if (frame.type === "feed_trades") {
      const stream = rig.subToStream.get(frame.sub);
      if (!stream) {
        rawEmit(frame);
        return;
      }
      const key = `${stream.channel}|${stream.venue}|${stream.symbol}`;
      if (rig.hub.open().some((conn) => conn.streams.has(key))) {
        rig.hub.push(stream, { channel: "trades", data: frame.trades.map(toTradePrint) });
      }
      if (kiwoomCarries("trades", stream.venue, stream.symbol)) {
        for (const trade of frame.trades) {
          sendTo(rig.kiwoom, KEY_ONE.appKey, toKiwoomTradeMessage(stream.symbol, trade));
        }
      }
      return;
    }
    rawEmit(frame);
  };
}

async function seedVaultKeys(rig: DirectRig, keys: readonly { readonly key: VaultSeedKey; readonly accountNo: string }[], force = false, targetPage?: Page): Promise<void> {
  const missing = force ? keys : keys.filter((entry) => !rig.seededKeys.has(entry.key.appKey));
  if (missing.length === 0) return;
  for (const entry of missing) {
    rig.kiwoom.accounts[entry.key.appKey] = entry.accountNo;
    rig.seededKeys.add(entry.key.appKey);
  }
  await seedVaultStorage(targetPage ?? rig.context, missing.map((entry) => entry.key));
}

export const test = directAppTest.extend<{ directOrderRig: DirectRig }>({
  directOrderRig: [
    async ({ context, page, scenario, kiwoom, gateway, hub, owners, audits }, use) => {
      await showDirectMeta(context, gateway);
      const rig: DirectRig = {
        context,
        kiwoom,
        gateway,
        hub,
        owners,
        audits,
        seededKeys: new Set(),
        keyAccounts: { [KEY_ONE.appKey]: ENGINE_ACCOUNT },
        desiredAccounts: {},
        heldWrites: new Map(),
        heldOpenOrders: [],
        fillGates: new Map(),
        lastOrderByNo: new Map(),
        subToStream: new Map(),
        recordedSubs: new Set(),
        pendingAfterHours: new Map(),
        ordersEnabled: false,
        api: null,
      };
      kiwoom.accounts = rig.keyAccounts;
      bridgeScenarioLive(rig, scenario);
      await seedVaultKeys(rig, [{ key: KEY_ONE, accountNo: ENGINE_ACCOUNT }], false, page);
      directRigs.set(scenario, rig);
      await use(rig);
      hub.onClientMessage = undefined;
      kiwoom.onWsMessage = undefined;
      directRigs.delete(scenario);
    },
    { auto: true },
  ],
});

export { expect };

function accountTailFor(rig: DirectRig, appKey: string): string {
  return rig.keyAccounts[appKey] ?? ENGINE_ACCOUNT;
}

function accountRefFor(rig: DirectRig, appKey: string): string {
  return `kiwoom:${accountTailFor(rig, appKey)}`;
}

function scopeDataFor(rig: DirectRig, api: Api, appKey: string): { ref: string; data: AccountData } {
  const ref = accountRefFor(rig, appKey);
  const directMatch = api.accounts[ref];
  if (directMatch !== undefined) return { ref, data: directMatch };
  const fallback: AccountData = {
    open: api.open,
    holdings: api.holdings,
    creditHoldings: api.creditHoldings,
    executions: api.executions,
    orderable: api.orderable,
    creditOrderable: api.creditOrderable,
  };
  if (appKey === KEY_ONE.appKey) {
    return { ref, data: api.accounts[ACCOUNT] ?? fallback };
  }
  return { ref, data: api.accounts[SECOND_ACCOUNT] ?? fallback };
}

function kiwoomVenueCode(venue: Venue): string {
  if (venue === "nxt") return "2";
  if (venue === "combined") return "0";
  return "1";
}

function venueFromKiwoomOrder(code: string | undefined): Venue {
  if (code === "NXT" || code === "2") return "nxt";
  if (code === "SOR" || code === "0") return "combined";
  return "krx";
}

function toKiwoomOpenRow(order: TradingOpenOrder) {
  return {
    ord_no: order.orderNo,
    stk_cd: order.code,
    ord_qty: String(order.quantity),
    ord_pric: String(order.price),
    oso_qty: String(order.openQuantity),
    io_tp_nm: order.credit ? (order.side === "buy" ? "+매수신용" : "-매도신용") : (order.side === "buy" ? "+매수" : "-매도"),
    trde_tp: order.afterHours === "post" ? "장마감후시간외" : order.afterHours === "pre" ? "장시작전시간외" : "보통",
    tm: order.orderedAt.replaceAll(":", "") || "100000",
    stex_tp: kiwoomVenueCode(order.venue),
    ...(order.stopPrice === undefined ? {} : { trde_tp: "스톱지정가", stop_pric: String(order.stopPrice) }),
  };
}

function toKiwoomBalanceRow(holding: CreditHoldingFixture, credit = false) {
  return {
    stk_cd: `A${holding.code}`,
    stk_nm: holding.name,
    evltv_prft: String(holding.evaluationProfit),
    prft_rt: holding.profitRateCenti === null ? "0.00" : (holding.profitRateCenti / 100).toFixed(2),
    pur_pric: String(holding.averagePrice),
    rmnd_qty: String(holding.quantity),
    trde_able_qty: String(holding.sellableQuantity),
    cur_prc: String(holding.currentPrice),
    crd_tp: credit ? "10" : "00",
    ...(credit ? { crd_loan_dt: holding.loanDate ?? "20261201" } : {}),
  };
}

function toKiwoomFillRow(execution: TradingExecution) {
  return {
    ord_no: execution.orderNo,
    stk_cd: `A${execution.code}`,
    io_tp_nm: execution.side === "buy" ? "+매수" : "-매도",
    cntr_qty: String(execution.quantity),
    cntr_uv: String(execution.price),
    cnfm_tm: execution.time,
    dmst_stex_tp: execution.venue === "nxt" ? "NXT" : execution.venue === "combined" ? "SOR" : "KRX",
  };
}

function toKiwoomOrderAnswer(reply: { readonly status?: number; readonly body: unknown }): ApiAnswer {
  if (reply.status !== undefined && reply.status >= 500) {
    return { status: 200, body: JSON.stringify({ return_code: 99, return_msg: "처리를 확인하지 못했습니다" }) };
  }
  const body = reply.body as Partial<OrderCommand> | null;
  if (body && body.state === "unknown") {
    return { status: 200, body: JSON.stringify({ return_code: 0 }) };
  }
  if (body && body.state === "rejected") {
    if (body.reason === "buy_over_buying_power") {
      return { body: JSON.stringify({ return_code: 20, return_msg: "매수 가능 금액을 넘습니다[2000:매수 가능 금액을 넘습니다]" }) };
    }
    if (body.reason === "order_not_found") {
      return { body: JSON.stringify({ return_code: 20, return_msg: "정정·취소할 주문을 찾지 못했습니다[2000:정정·취소할 주문을 찾지 못했습니다]" }) };
    }
    if (body.reason === "invalid_order") {
      return { body: JSON.stringify({ return_code: 20, return_msg: "주문 내용이 올바르지 않습니다[2000:주문 내용이 올바르지 않습니다]" }) };
    }
    if (body.reason === "out_of_limit") {
      return { body: JSON.stringify({ return_code: 20, return_msg: "상·하한가 범위를 벗어난 가격입니다[2000:상·하한가 범위를 벗어난 가격입니다]" }) };
    }
    if (body.reason === "off_tick") {
      return { body: JSON.stringify({ return_code: 20, return_msg: "호가 단위에 맞지 않는 가격입니다[2000:호가 단위에 맞지 않는 가격입니다]" }) };
    }
    return { body: NXT_UNORDERABLE };
  }
  return { body: ACK_OK(body?.orderNo ?? "0000099") };
}

function toKiwoomOpenOrdersAnswer(reply: { readonly status?: number; readonly body: unknown }): ApiAnswer {
  if (reply.status !== undefined && reply.status >= 500) {
    return { status: reply.status, body: JSON.stringify(reply.body) };
  }
  const body = reply.body as { readonly orders?: readonly TradingOpenOrder[]; readonly oso?: unknown[] } | null;
  if (body && Array.isArray(body.oso)) return { body: JSON.stringify(body) };
  const orders = body?.orders ?? [];
  return { body: JSON.stringify({ oso: orders.map(toKiwoomOpenRow), return_code: 0, return_msg: "정상" }) };
}

function createHold(
  queue: PendingKiwoomHold[],
  toAnswer: (response: { readonly status?: number; readonly body: unknown }) => ApiAnswer = toKiwoomOrderAnswer,
): HeldOrderAction {
  let resolveReceived!: () => void;
  let resolveReply!: (answer: ApiAnswer) => void;
  const received = new Promise<void>((resolve) => {
    resolveReceived = resolve;
  });
  const replyPromise = new Promise<ApiAnswer>((resolve) => {
    resolveReply = resolve;
  });
  queue.push({ resolveReceived, replyPromise, resolveReply });
  return {
    received,
    reply(response) {
      resolveReply(toAnswer(response));
    },
  };
}

export function holdOrderWrite(scenario: Scenario, name: "place" | "modify" | "cancel"): HeldOrderAction {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  const queue = rig.heldWrites.get(name) ?? [];
  rig.heldWrites.set(name, queue);
  return createHold(queue);
}

export function holdOpenOrders(scenario: Scenario): HeldOrderAction {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  return createHold(rig.heldOpenOrders, toKiwoomOpenOrdersAnswer);
}

export function holdExecutionDay(scenario: Scenario, day: string): HeldFillDay {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  let resolveReceived!: () => void;
  let settle!: (verdict: "release" | "fail") => void;
  const received = new Promise<void>((resolve) => {
    resolveReceived = resolve;
  });
  const verdict = new Promise<"release" | "fail">((resolve) => {
    settle = resolve;
  });
  rig.fillGates.set(day, { resolveReceived, verdict });
  return { received, release: () => settle("release"), fail: () => settle("fail") };
}

export function holdOrderIntent(scenario: Scenario): HeldAuditCall {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  return rig.audits.holdIntent();
}

export function intentIds(scenario: Scenario): string[] {
  const rig = directRigs.get(scenario);
  if (!rig) return [];
  return rig.audits.of("intent").map((call) => String((call.body as { order?: { idempotencyKey?: string } })?.order?.idempotencyKey ?? ""));
}

export function emitOrderFill(scenario: Scenario, orderNo: string, filledNow: number, cumulativeQuantity: number): void {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  const open = rig.api?.open.find((order) => order.orderNo === orderNo);
  const remembered = open ?? rig.lastOrderByNo.get(orderNo);
  const remaining = open?.openQuantity ?? Math.max(0, (remembered?.quantity ?? cumulativeQuantity) - cumulativeQuantity);
  const total = Math.max(remembered?.quantity ?? cumulativeQuantity, remaining + cumulativeQuantity);
  const price = remembered?.price ?? BASE;
  const code = remembered?.code ?? CODE;
  const side = remembered?.side ?? "buy";
  sendTo(
    rig.kiwoom,
    KEY_ONE.appKey,
    JSON.stringify({
      trnm: "REAL",
      data: [
        {
          type: "00",
          item: code,
          values: {
            "9201": accountTailFor(rig, KEY_ONE.appKey),
            "9203": orderNo,
            "9001": `A${code}`,
            "913": "체결",
            "900": String(total),
            "901": String(price),
            "902": String(remaining),
            "904": "0000000",
            "905": side === "buy" ? "+매수" : "-매도",
            "906": "보통",
            "907": side === "buy" ? "2" : "1",
            "914": String(price),
            "915": `+${filledNow}`,
            "911": String(cumulativeQuantity),
            "909": String(Date.now() % 100_000).padStart(5, "0"),
          },
        },
      ],
    }),
  );
}

export function emitAccountUpdate(scenario: Scenario, orderNo = "0000001"): void {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  const hasOpen = rig.api?.open.some((order) => order.orderNo === orderNo) ?? false;
  const side = rig.api?.open.find((order) => order.orderNo === orderNo)?.side ?? "buy";
  sendTo(
    rig.kiwoom,
    KEY_ONE.appKey,
    JSON.stringify({
      trnm: "REAL",
      data: [{
        type: "00",
        item: hasOpen ? CODE : "",
        values: {
          "9201": accountTailFor(rig, KEY_ONE.appKey),
          "9203": orderNo,
          "913": "접수",
          ...(hasOpen ? { "905": side === "buy" ? "+매수" : "-매도", "902": String(rig.api?.open.find((order) => order.orderNo === orderNo)?.openQuantity ?? 0) } : {}),
        },
      }],
    }),
  );
}

export function confirmOrdersOn(scenario: Scenario): void {
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, confirmOrders: true } });
}

export function ordersOn(scenario: Scenario, others: OrdersAccount[] = [], marketTail = "01", firstAlias?: string): void {
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  rig.ordersEnabled = true;
  const marketAccountNo = `${ENGINE_ACCOUNT.slice(0, 6)}${marketTail}${ENGINE_ACCOUNT.slice(8)}`;
  rig.keyAccounts[KEY_ONE.appKey] = marketAccountNo;
  if (firstAlias !== undefined) rig.firstKeyLabel = firstAlias;
  const active = others.filter((other) => other.broker === "kiwoom" && other.state === "on");
  for (let index = 0; index < active.length; index += 1) {
    const other = active[index]!;
    const appKey = index === 0 ? KEY_TWO.appKey : `${KEY_TWO.appKey}-${index + 1}`;
    const tail = other.accountTail ?? String(5 + index).padStart(2, "0");
    const accountNo = `${ENGINE_ACCOUNT.slice(0, 6)}${tail}${ENGINE_ACCOUNT.slice(8)}`;
    rig.keyAccounts[appKey] = accountNo;
    rig.desiredAccounts[appKey] = { label: other.alias, accountNo };
  }
}

export const accountData = (patch: Partial<AccountData> = {}): AccountData => ({ open: [], holdings: [], executions: [], orderable: {}, ...patch });

function installDirectTradingApi(rig: DirectRig, api: Api): void {
  rig.api = api;
  for (const order of api.open) rig.lastOrderByNo.set(order.orderNo, { ...order });
  const latestCommandId = (): string => {
    const last = rig.audits.of("intent").at(-1)?.body as { order?: { idempotencyKey?: string } } | undefined;
    return last?.order?.idempotencyKey ?? "cmd-synthetic-0001";
  };
  rig.kiwoom.apiAnswer = async (request: ApiRequest): Promise<ApiAnswer | undefined> => {
    const { ref, data } = scopeDataFor(rig, api, request.appKey);
    if (request.apiId === "ka00001") {
      return { body: JSON.stringify({ acctNo: accountTailFor(rig, request.appKey), return_code: 0, return_msg: "정상" }) };
    }
    if (request.apiId === "ka10075") {
      api.seen.push({ path: "/api/trading/open-orders", account: ref });
      if (api.openOrdersFail) {
        return { status: 200, body: JSON.stringify({ return_code: 20, return_msg: "조회 실패[2000:조회 실패]" }) };
      }
      for (const order of data.open) rig.lastOrderByNo.set(order.orderNo, { ...order });
      const held = rig.heldOpenOrders.shift();
      if (held) {
        held.resolveReceived();
        return held.replyPromise;
      }
      return { body: JSON.stringify({ oso: data.open.map(toKiwoomOpenRow), return_code: 0, return_msg: "정상" }) };
    }
    if (request.apiId === "kt00018") {
      api.seen.push({ path: "/api/trading/balance", account: ref });
      const creditHoldings = data.creditHoldings ?? [];
      return {
        body: JSON.stringify({
          tot_pur_amt: String(api.balanceTotals?.totalPurchase ?? 0),
          tot_evlt_amt: String(api.balanceTotals?.totalEvaluation ?? 0),
          tot_evlt_pl: String(api.balanceTotals?.totalProfit ?? 0),
          prsm_dpst_aset_amt: String(api.balanceTotals?.asset ?? 0),
          acnt_evlt_remn_indv_tot: [
            ...data.holdings.map((holding) => toKiwoomBalanceRow(holding, false)),
            ...creditHoldings.map((holding) => toKiwoomBalanceRow(holding, true)),
          ],
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    if (request.apiId === "kt00007" && request.body.qry_tp === ORDER_ROWS_QUERY) {
      return { body: JSON.stringify({ acnt_ord_cntr_prps_dtl: api.orderRows?.[request.body.ord_dt ?? ""] ?? [], return_code: 0, return_msg: "정상" }) };
    }
    if (request.apiId === "kt00009") {
      return { body: JSON.stringify({ acnt_ord_cntr_prst_array: api.dayFills?.[request.body.ord_dt ?? ""] ?? [], return_code: 0, return_msg: "정상" }) };
    }
    if (request.apiId === "kt00007") {
      api.seen.push({ path: "/api/trading/executions", account: ref });
      const day = request.body.ord_dt ?? "";
      const gate = rig.fillGates.get(day);
      if (gate) {
        gate.resolveReceived();
        if ((await gate.verdict) === "fail") return { status: 503, body: JSON.stringify({ return_code: 1, return_msg: "합성 장애" }) };
      }
      if (api.failingDays?.includes(day)) return { status: 503, body: JSON.stringify({ return_code: 1, return_msg: "합성 장애" }) };
      if (api.servedFrom !== undefined && day < api.servedFrom) return { body: HISTORY_LIMIT };
      const dated = data.history ?? api.history;
      const executions = dated === undefined ? data.executions : (dated[day] ?? []);
      return { body: JSON.stringify({ acnt_ord_cntr_prps_dtl: executions.map(toKiwoomFillRow), return_code: 0, return_msg: "정상" }) };
    }
    if (request.apiId === "kt00001") {
      api.seen.push({ path: "/api/trading/funds", account: ref });
      if (api.fundsFail) return { status: 503, body: JSON.stringify({ return_code: 1, return_msg: "합성 장애" }) };
      return {
        body: JSON.stringify({
          entr: String(data.orderable.deposit ?? 520_000_000),
          d1_entra: String(api.funds.d1),
          d2_entra: String(api.funds.d2),
          pymn_alow_amt: String(api.funds.withdrawable),
          loan_sum: String(api.funds.loan),
          crd_grnt_rt: api.funds.collateralRate,
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    if (request.apiId === "kt00011") {
      api.seen.push({ path: "/api/trading/orderable", account: ref });
      api.orderableQueries.push("buy");
      if (api.buyableFailure) {
        return { status: api.buyableFailure.status, body: JSON.stringify(api.buyableFailure.body) };
      }
      const figures = { cashAmount: 500_000_000, cashQuantity: 100_000, marginAmount: 1_500_000_000, marginQuantity: 300_000, deposit: 520_000_000, unpaid: 0, stockRate: 100, accountRate: 100, appliedRate: 100, ...data.orderable };
      const applied = Math.round(figures.appliedRate ?? 100);
      const marginAmount = String(figures.marginAmount ?? figures.cashAmount ?? 500_000_000);
      const marginQuantity = String(figures.marginQuantity ?? figures.cashQuantity ?? 100_000);
      const rateFields = [20, 30, 40, 50, 60, 100].includes(applied)
        ? { [`profa_${applied}ord_alow_amt`]: marginAmount, [`profa_${applied}ord_alowq`]: marginQuantity }
        : {};
      return {
        body: JSON.stringify({
          stk_profa_rt: `${(figures.stockRate ?? 100).toFixed(2)}`,
          profa_rt: `${(figures.accountRate ?? 100).toFixed(2)}`,
          aplc_rt: `${(figures.appliedRate ?? 100).toFixed(2)}`,
          min_ord_alow_amt: String(figures.cashAmount ?? 500_000_000),
          min_ord_alowq: String(figures.cashQuantity ?? 100_000),
          profa_100ord_alow_amt: marginAmount,
          profa_100ord_alowq: marginQuantity,
          ...rateFields,
          entr: String(figures.deposit ?? 520_000_000),
          uncla: String(figures.unpaid ?? 0),
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    if (request.apiId === "kt00012") {
      api.seen.push({ path: "/api/trading/credit-orderable", account: ref });
      const credit = data.creditOrderable ?? api.creditOrderable;
      if (credit.failure) {
        return {
          status: credit.failure.status ?? 200,
          body: JSON.stringify({ return_code: credit.failure.returnCode ?? 2, return_msg: credit.failure.returnMsg }),
        };
      }
      const depositRate = credit.depositRate ?? 45;
      const amount = credit.amount ?? 42_500_000;
      const quantity = credit.quantity ?? 590;
      return {
        body: JSON.stringify({
          stk_assr_rt: "B",
          stk_assr_rt_nm: `${depositRate}%`,
          min_amt: String(amount),
          min_qty: String(quantity),
          out_alowa: String(amount),
          out_pos_qty: String(quantity),
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    if (request.apiId === "kt20017") {
      const credit = data.creditOrderable ?? api.creditOrderable;
      const eligible = credit.eligible !== false;
      const text = credit.eligibleText ?? (eligible ? "< A군 신용융자 가능 >" : "< 신용융자 불가 >");
      return {
        body: JSON.stringify({
          crd_alow_yn: text,
          return_code: 0,
          return_msg: "정상",
        }),
      };
    }
    if (request.apiId === "kt10000" || request.apiId === "kt10001" || request.apiId === "kt10006" || request.apiId === "kt10007") {
      api.kiwoomOrders.push({ apiId: request.apiId, path: request.path, account: ref, body: { ...request.body } });
      const credit = request.apiId === "kt10006" || request.apiId === "kt10007";
      const writeBody = {
        commandId: latestCommandId(),
        account: ref,
        apiId: request.apiId,
        funding: credit ? "credit" : "cash",
        side: request.apiId === "kt10000" || request.apiId === "kt10006" ? "buy" : "sell",
        code: request.body.stk_cd ?? CODE,
        price: Number(request.body.ord_uv ?? 0),
        quantity: Number(request.body.ord_qty ?? 0),
        venue: venueFromKiwoomOrder(request.body.dmst_stex_tp),
      };
      api.writes.push({ path: "/api/trading/commands/place", body: writeBody, header: "1", account: ref });
      const held = rig.heldWrites.get("place")?.shift();
      if (held) {
        held.resolveReceived();
        return held.replyPromise;
      }
      if (api.placeReply.state === "rejected") return toKiwoomOrderAnswer({ body: api.placeReply });
      if (api.placeReply.state === "unknown") return { status: 200, body: JSON.stringify({ return_code: 0 }) };
      return { body: ACK_OK(api.placeReply.orderNo ?? "0000099") };
    }
    if (request.apiId === "kt10002" || request.apiId === "kt10008") {
      api.kiwoomOrders.push({ apiId: request.apiId, path: request.path, account: ref, body: { ...request.body } });
      const writeBody = {
        commandId: latestCommandId(),
        account: ref,
        apiId: request.apiId,
        orderNo: request.body.orig_ord_no ?? "",
        code: request.body.stk_cd ?? CODE,
        price: Number(request.body.mdfy_uv ?? 0),
        quantity: Number(request.body.mdfy_qty ?? 0),
      };
      api.writes.push({ path: "/api/trading/commands/modify", body: writeBody, header: "1", account: ref });
      if (api.onModify) {
        const custom = api.onModify({ orderNo: writeBody.orderNo, price: writeBody.price, quantity: writeBody.quantity });
        if (custom) return toKiwoomOrderAnswer({ body: custom });
      }
      const held = rig.heldWrites.get("modify")?.shift();
      if (held) {
        held.resolveReceived();
        return held.replyPromise;
      }
      return { body: ACK_OK("0000099") };
    }
    if (request.apiId === "kt10003" || request.apiId === "kt10009") {
      api.kiwoomOrders.push({ apiId: request.apiId, path: request.path, account: ref, body: { ...request.body } });
      const targetOrderNo = request.body.orig_ord_no ?? "";
      const matchedOrder = data.open.find((order) => order.orderNo === targetOrderNo) ?? rig.lastOrderByNo.get(targetOrderNo);
      const writeBody = {
        commandId: latestCommandId(),
        account: ref,
        apiId: request.apiId,
        orderNo: targetOrderNo,
        code: request.body.stk_cd ?? CODE,
        quantity: Number(request.body.cncl_qty ?? 0),
        side: matchedOrder?.side,
        price: matchedOrder?.price,
      };
      api.writes.push({ path: "/api/trading/commands/cancel", body: writeBody, header: "1", account: ref });
      const held = rig.heldWrites.get("cancel")?.shift();
      if (held) {
        held.resolveReceived();
        return held.replyPromise;
      }
      if (api.cancelFailure) {
        return {
          status: api.cancelFailure.status ?? 200,
          body: JSON.stringify({ return_code: api.cancelFailure.returnCode ?? 20, return_msg: api.cancelFailure.returnMsg }),
        };
      }
      if (api.batchFailures > 0) {
        api.batchFailures -= 1;
        return { status: 200, body: JSON.stringify({ return_code: 99, return_msg: "처리를 확인하지 못했습니다" }) };
      }
      return { body: ACK_OK(request.body.orig_ord_no ?? "0000099") };
    }
    return undefined;
  };
}

export function tradingApi(scenario: Scenario, open: TradingOpenOrder[] = []): Api {
  const api: Api = { open, blocked: false, writes: [], kiwoomOrders: [], placeReply: {}, batchFailures: 0, holdings: [HELD], creditHoldings: [], orderableQueries: [], buyableFailure: null, orderable: {}, creditOrderable: {}, executions: [], accounts: {}, seen: [], funds: { d1: 520_000_000, d2: 500_000_000, withdrawable: 480_000_000, loan: 0, collateralRate: "0.00" } };
  const rig = directRigs.get(scenario);
  if (!rig) throw new Error("directOrderRig가 필요합니다");
  installDirectTradingApi(rig, api);
  return api;
}

export function snapshot(base: number) {
  return {
    symbol: CODE,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 20 + i })),
    totalAskQuantity: 1000,
    totalBidQuantity: 3000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

export const askAtLastSnapshot = (spreadGap = 0): ReturnType<typeof snapshot> => ({
  ...snapshot(BASE),
  asks: Array.from({ length: 10 }, (_, i) => ({ price: BASE + 100 * i, quantity: 10 + i })),
  bids: Array.from({ length: 10 }, (_, i) => ({ price: BASE - 100 - spreadGap - 100 * i, quantity: 20 + i })),
});

type DockTree = { kind: "group"; id: string; tabs: string[]; active: string } | { kind: "split"; dir: "row" | "column"; ratio: number; first: DockTree; second: DockTree };

function ordersBelowCharts(windows: readonly LayoutWindow[]): DockTree {
  const left = windows.filter((window) => window.kind === "chart" || window.kind === "order").map((window) => window.id);
  const right = windows.filter((window) => window.kind !== "chart" && window.kind !== "order").map((window) => window.id);
  const groups: DockTree[] = left.map((id, index) => ({ kind: "group", id: `g${index + 1}`, tabs: [id], active: id }));
  const stack = (rest: DockTree[]): DockTree => rest.length === 1 ? rest[0]! : { kind: "split", dir: "column", ratio: 1 / rest.length, first: rest[0]!, second: stack(rest.slice(1)) };
  const column = stack(groups);
  return right.length ? { kind: "split", dir: "row", ratio: 0.72, first: column, second: { kind: "group", id: `g${left.length + 1}`, tabs: right, active: right[0]! } } : column;
}

export async function seedDirectRig(page: Page, scenario: Scenario): Promise<void> {
  const rig = directRigs.get(scenario);
  if (rig) {
    const updates: { readonly key: VaultSeedKey; readonly accountNo: string }[] = [];
    if (rig.firstKeyLabel !== undefined) {
      updates.push({ key: { ...KEY_ONE, label: rig.firstKeyLabel }, accountNo: rig.keyAccounts[KEY_ONE.appKey] ?? ENGINE_ACCOUNT });
    }
    for (const [appKey, info] of Object.entries(rig.desiredAccounts)) {
      updates.push({ key: { ...KEY_TWO, appKey, label: info.label }, accountNo: info.accountNo });
    }
    await seedVaultKeys(rig, updates, rig.firstKeyLabel !== undefined, page);
    if (rig.api && rig.api.funding === "credit") {
      const ref = accountRefFor(rig, KEY_ONE.appKey);
      await page.addInitScript((targetRef: string) => {
        const key = `tikk-gw-funding:${targetRef}`;
        if (localStorage.getItem(key) === null) localStorage.setItem(key, "credit");
      }, ref);
    }
  }
}

export async function openOrderWindow(page: Page, scenario: Scenario, withSecondChart = false, savedVenue: Venue = "krx", limits: { upper: number | null; lower: number | null } = { upper: 91_000, lower: 49_000 }, bookFails = false, book: ReturnType<typeof snapshot> = snapshot(BASE), arrange: (windows: LayoutWindow[]) => LayoutWindow[] = (windows) => windows, waitForWindow = true, rightEdgeWidth: number | null = null): Promise<void> {
  await seedDirectRig(page, scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ...(withSecondChart ? [{ id: "cell-1", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } satisfies LayoutWindow] : []),
    ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "watchlist" && w.kind !== "screener"),
    { id: "order", link: null, kind: "order", venue: savedVenue },
  ];
  const arranged = arrange(windows);
  const placement = rightEdgeWidth === null
    ? { v: 1, dock: { root: ordersBelowCharts(arranged), floats: [] }, canvas: null }
    : { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0, y: 0, w: 0.2, h: 0.2 }, order: { x: 1 - rightEdgeWidth / 1440, y: 0.01, w: rightEdgeWidth / 1440, h: 0.95 } }, order: ["cell-0", "order"] } };
  scenario.documents.saveLayout({ ...layout, windows: arranged, placement, revision: layout.revision + 1 });
  if (rightEdgeWidth !== null) scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  pinQuote(scenario, CODE, directRigs.get(scenario)?.api?.quotePrice ?? BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: limits.upper, lowerLimit: limits.lower, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, bookFails ? { status: 503, body: { error: { code: "internal", message: "호가 조회 실패", reason: null, retryAt: null, manualActionRequired: false } } } : { body: book });
  scenario.reply((url) => url.pathname === "/api/symbols/000660/order-book", { body: { ...snapshot(BASE), symbol: "000660" } });
  scenario.reply((url) => url.pathname === "/api/symbols/000660/fundamentals", { body: { symbol: "000660", upperLimit: null, lowerLimit: null } });
  for (const symbol of [CODE, "000660"]) scenario.on((url) => url.pathname === `/api/symbols/${symbol}/trades`, (request) => ({ body: { symbol, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", trades: [], skippedRows: 0 } }));
  await page.setViewportSize({ width: 1440, height: 1500 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  if (!waitForWindow) return;
  if (rightEdgeWidth === null) await activateWindow(page, "호가주문");
  await orderConnected(page);
  if (!bookFails) await expect(win(page).getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
}

export async function openNormalOrderRig(page: Page, scenario: Scenario, withBook = false, bookLink: "a" | "b" | null = "a", orderLink: "a" | "b" | null = "a", fixedClock = false) {
  await seedDirectRig(page, scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ...(withBook && bookLink === "b" ? [{ id: "cell-b", link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS } satisfies LayoutWindow] : []),
    { id: "normal-order", link: orderLink, kind: "normal_order" },
    ...(withBook ? [{ id: "book", link: bookLink, kind: "book" } satisfies LayoutWindow] : []),
  ];
  const rects: Record<string, { x: number; y: number; w: number; h: number }> = {
    "cell-0": { x: 0.01, y: 0.01, w: 0.3, h: 0.3 },
    ...(withBook && bookLink === "b" ? { "cell-b": { x: 0.01, y: 0.34, w: 0.3, h: 0.3 } } : {}),
    "normal-order": { x: 0.34, y: 0.01, w: 0.3, h: 0.8 },
    ...(withBook ? { book: { x: 0.66, y: 0.01, w: 0.3, h: 0.9 } } : {}),
  };
  const order = ["cell-0", ...(withBook && bookLink === "b" ? ["cell-b"] : []), "normal-order", ...(withBook ? ["book"] : [])];
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order } }, revision: layout.revision + 1 });
  const ui = scenario.documents.uiState();
  const prefs = (ui.prefs ?? {}) as Record<string, unknown>;
  const orderSettings = (prefs.orderSettings ?? {}) as Record<string, unknown>;
  scenario.documents.saveUiState({
    ...ui,
    placementMode: "canvas",
    prefs: { ...prefs, orderSettings: { ...orderSettings, confirmOrders: false } },
  });
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, (request) => ({ body: { symbol: CODE, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", trades: [], skippedRows: 0 } }));
  if (fixedClock) await page.clock.setFixedTime(new Date(scenario.now));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const normalWin = page.getByTestId("normal-order-window");
  await expect(normalWin).toBeVisible();
  await expect(normalWin).toHaveAttribute("data-writable", "");
  await expect(normalWin.getByTestId("normal-order-price-input")).toHaveValue("70,000");
  return normalWin;
}

export async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 보이지 않는 요소입니다");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function dragChip(page: Page, chip: Locator, to: { x: number; y: number }, release = true): Promise<void> {
  const from = await center(chip);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  if (release) await page.mouse.up();
}

