import type { Locator, Page } from "@playwright/test";
import type { FeedVenue } from "../../src/api/generated/contract/FeedVenue";
import type { OrderBook } from "../../src/api/generated/OrderBook";
import type { TapeMatrixCell } from "../../src/api/generated/TapeMatrixCell";
import type { Venue } from "../../src/api/generated/Venue";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario } from "../harness";
import { ACCOUNT_NUMBER, CHART_SETTINGS, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, tradingMs } from "./direct-app";
import type { FakeFeedHub } from "./feed-hub";
import { BALANCE_PAGE, BUYING_POWER, FUNDS, NO_FILLS, OPEN_PAGE, type SyntheticKiwoom } from "./kiwoom-direct/synthetic";
import { serveRankings } from "./ranking-data";
import { KEY_ONE } from "./vault-engine";

export const ETF = "069500";
export const BALANCE_HOLDING = "005930";
export const DAY_MS = 86_400_000;
const LAST_PRICE = 35_400;
const TICK = 5;
const LEVELS = 10;

const closingLevels = (from: number, step: number) => Array.from({ length: LEVELS }, (_, depth) => ({ price: from + step * depth, quantity: 100 * (depth + 1) }));

const YESTERDAY_BOOK: OrderBook = {
  symbol: ETF,
  asks: closingLevels(LAST_PRICE + TICK, TICK),
  bids: closingLevels(LAST_PRICE, -TICK),
  totalAskQuantity: 5_500,
  totalBidQuantity: 5_500,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: "15:30:00",
  expected: null,
};

export interface OpeningApp {
  readonly page: Page;
  readonly kiwoom: SyntheticKiwoom;
  readonly row: Locator;
  readonly book: Locator;
  readonly order: Locator;
}

export interface OpeningRig {
  readonly page: Page;
  readonly scenario: Scenario;
  readonly kiwoom: SyntheticKiwoom;
  readonly hub: FakeFeedHub;
}

export interface OpeningOptions {
  readonly nxtEnabled?: boolean;
  readonly lastTradeMs?: number;
  readonly keyless?: boolean;
  readonly collected?: boolean;
  readonly venue?: Venue;
  readonly watched?: readonly string[];
  readonly otherList?: { readonly name: string; readonly symbols: readonly string[] };
  readonly tape?: boolean;
  readonly tapeCells?: readonly TapeMatrixCell[];
  readonly orderWindow?: OrderWindowKind;
}

type OrderWindowKind = "order" | "normal_order";

const ORDER_WINDOW_TEST_IDS: Record<OrderWindowKind, string> = { order: "order-window", normal_order: "normal-order-window" };

function prepare({ scenario, kiwoom, hub }: OpeningRig, { nxtEnabled = false, lastTradeMs = tradingMs("15:30:00") - DAY_MS, venue = "combined", watched = [ETF], otherList, tape = false, tapeCells = [{ symbol: ETF }], collected = false, orderWindow = "order" }: OpeningOptions): void {
  const lastTradeAt = lastTradeMs / 1000;
  if (!collected) hub.rejects.set(ETF, "not_collected");
  kiwoom.accounts[KEY_ONE.appKey] = ACCOUNT_NUMBER;
  kiwoom.apiAnswer = (request) => {
    if (request.apiId === "kt00018") return { body: BALANCE_PAGE };
    if (request.apiId === "ka10075") return { body: OPEN_PAGE([]) };
    if (request.apiId === "kt00011") return { body: BUYING_POWER };
    if (request.apiId === "kt00001") return { body: FUNDS };
    if (request.apiId === "kt00007") return { body: NO_FILLS };
    return undefined;
  };
  scenario.on("/api/server-mode", () => ({ body: { mode: "public", marketClosedToday: false } }));
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), venue });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const watchlist = saved.windows.find((window) => window.kind === "watchlist");
  if (!watchlist) throw new Error("기본 레이아웃에 관심종목 창이 없다");
  const group = (id: string) => ({ kind: "group", id: `g-${id}`, tabs: [id], active: id });
  const split = (ratio: number, first: object, second: object) => ({ kind: "split", dir: "row", ratio, first, second });
  scenario.documents.saveLayout({
    ...saved,
    windows: [
      { id: "cell-0", link: null, kind: "chart", symbol: ETF, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
      { id: "book", link: null, kind: "book", symbol: ETF },
      orderWindow === "order" ? { id: "order", link: null, kind: orderWindow, venue: "combined", symbol: ETF } : { id: "order", link: null, kind: orderWindow },
      ...(tape ? [{ id: "tape_matrix", link: null, kind: "tape_matrix" as const, grid: { cols: 2, rows: 2, cells: [...tapeCells] } }] : []),
      watchlist,
    ],
    placement: { v: 1, dock: { root: split(0.2, group("cell-0"), split(0.3, group("book"), tape ? split(0.4, group("order"), split(0.5, group("tape_matrix"), group(watchlist.id))) : split(0.5, group("order"), group(watchlist.id)))), floats: [] }, canvas: null },
    revision: saved.revision + 1,
  });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [...watched] }, ...(otherList ? [{ id: "M", name: otherList.name, symbols: [...otherList.symbols] }] : [])] });
  scenario.reply(`/api/symbols/${ETF}`, { body: { code: ETF, name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled } });
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const query = new URL(request.url()).searchParams;
      const symbols = (query.get("symbols") ?? "").split(",").filter(Boolean);
      return { body: symbols.map((symbol) => ({ symbol, price: LAST_PRICE, change: 400, changeRate: 1.14, volume: 2_500_000, tradedMillionWon: 88_500, t: lastTradeAt, source: "polled", venue: query.get("venue") ?? "combined" })) };
    },
  );
  scenario.reply((url) => url.pathname === `/api/symbols/${ETF}/day-summary`, {
    body: { symbol: ETF, venue: "combined", price: LAST_PRICE, previousClose: 35_000, open: 35_050, high: 35_500, low: 34_950, volume: 2_500_000, tradeValueWon: 88_500_000_000, t: lastTradeAt },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${ETF}/trades`, { body: { symbol: ETF, venue: "combined", trades: [], skippedRows: 0 } });
  scenario.reply(`/api/symbols/${ETF}/fundamentals`, {
    body: { symbol: ETF, upperLimit: 46_020, lowerLimit: 24_780, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${ETF}/order-book`, { body: YESTERDAY_BOOK });
  scenario.reply((url) => url.pathname === `/api/symbols/${ETF}/quote-depth`, { body: { available: false, venue: "combined", source: "close", days: [], points: [] } });
  scenario.on(
    (url) => url.pathname === "/api/bars",
    (request) => {
      const query = new URL(request.url()).searchParams;
      const bars = [3, 4, 5, 6].map((day) => ({ t: Date.parse(`2026-11-0${day}T00:00:00+09:00`) / 1000, o: 35_000, h: 35_500, l: 34_900, c: LAST_PRICE, v: 1_000 }));
      return { body: { symbol: query.get("symbol") ?? ETF, venue: query.get("venue") ?? "combined", period: query.get("period") ?? "D", bars, current: null, nextBefore: null, seq: null } };
    },
  );
}

export interface PhoneOpening {
  readonly page: Page;
  readonly kiwoom: SyntheticKiwoom;
  readonly row: Locator;
  readonly price: Locator;
  readonly rate: Locator;
}

export type PhoneOpeningScreen = "home" | "watch" | "rank";

const phoneRowSelector = (screen: PhoneOpeningScreen): string => {
  switch (screen) {
    case "home":
      return `[data-watch-symbol="${ETF}"]`;
    case "watch":
      return `li[data-code="${ETF}"]`;
    case "rank":
      return `[data-rank-symbol="${ETF}"]`;
  }
};

const phoneRowClass = (screen: PhoneOpeningScreen): string => (screen === "rank" ? "phone-rank-row" : "phone-stock-row");

const beforeRegularOpen = (scenario: Scenario): boolean => scenario.now < tradingMs("09:00:00");

export async function openPhoneOpening(rig: OpeningRig, screen: PhoneOpeningScreen, options: OpeningOptions = {}): Promise<PhoneOpening> {
  const { page, scenario, kiwoom } = rig;
  prepare(rig, options);
  serveRankings(scenario, {
    rows: () => [{ rank: 1, code: ETF, name: "KODEX 200", listed: true, price: LAST_PRICE, changeRate: 1.14, figures: { kind: "tradeAmount", tradeAmount: 88_500_000_000, volume: 2_500_000, placesGained: 0 } }],
  });
  await showDirectMeta(page.context());
  await seedVaultKeys(page, [{ ...KEY_ONE, accountNo: ACCOUNT_NUMBER }]);
  await page.goto(`/?screen=${screen}`);
  const row = page.locator(phoneRowSelector(screen));
  const rowClass = phoneRowClass(screen);
  const phone: PhoneOpening = { page, kiwoom, row, price: row.locator(`.${rowClass}-price`), rate: row.locator(`.${rowClass}-rate`) };
  await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);
  if (screen === "watch" && !options.nxtEnabled && beforeRegularOpen(scenario)) {
    await expect(row).toContainText("KODEX 200");
    await expect(phone.price).toHaveCount(0);
  } else {
    await expectPhonePrice(phone, "35,400", "+1.14%");
  }
  return phone;
}

export async function expectPhonePrice(phone: PhoneOpening, price: string, changeRate: string): Promise<void> {
  await expect(phone.price).toHaveText(price);
  await expect(phone.rate).toContainText(changeRate);
}

export async function openOpening(rig: OpeningRig, options: OpeningOptions = {}): Promise<OpeningApp> {
  const { page, scenario, kiwoom } = rig;
  const orderWindow = options.orderWindow ?? "order";
  prepare(rig, options);
  await showDirectMeta(page.context());
  await page.setViewportSize({ width: 1920, height: 1000 });
  if (!options.keyless) await seedVaultKeys(page, [{ ...KEY_ONE, accountNo: ACCOUNT_NUMBER }]);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, /^10호가/);
  const app: OpeningApp = {
    page,
    kiwoom,
    row: page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${ETF}"]`),
    book: page.getByTestId("book-window"),
    order: page.getByTestId(ORDER_WINDOW_TEST_IDS[orderWindow]),
  };
  if (!options.keyless) await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);
  if (!options.nxtEnabled && beforeRegularOpen(scenario)) await expect(app.row).toContainText("KODEX 200");
  else await expect(app.row.locator('[data-cell="tradedValue"]')).toHaveText("885억");
  if (!options.keyless) {
    const filled = orderWindow === "order" ? ladders(app) : [app.book.getByTestId("price-ladder")];
    for (const ladder of filled) await expect(ladder.locator(".mw-lr")).toHaveCount(LEVELS * 2);
  } else {
    await expect(app.book.getByTestId("price-ladder")).toBeVisible();
  }
  return app;
}

const ladders = (app: OpeningApp): Locator[] => [app.book, app.order].map((window) => window.getByTestId("price-ladder"));

export async function expectPriceCells(app: OpeningApp, cells: { readonly price: string; readonly change: string | null; readonly changeRate: string }): Promise<void> {
  await expect(app.row.locator('[data-cell="price"]')).toHaveText(cells.price);
  const change = app.row.locator('[data-cell="change"]');
  if (cells.change === null) await expect(change).toHaveCount(0);
  else await expect(change).toHaveText(cells.change);
  await expect(app.row.locator('[data-cell="changeRate"]')).toContainText(cells.changeRate);
}

export async function expectBlankPriceCells(app: OpeningApp): Promise<void> {
  await expect(app.row.locator('[data-cell="price"]')).toHaveText("");
  for (const column of ["change", "changeRate", "tradedValue"]) await expect(app.row.locator(`[data-cell="${column}"]`)).toHaveCount(0);
}

export interface DayPrices {
  readonly open: string;
  readonly previousClose: string;
  readonly volume: string;
  readonly tradedValue: string;
}

export const YESTERDAY: DayPrices = { open: "35,050", previousClose: "35,000", volume: "250만", tradedValue: "885억" };
export const YESTERDAY_BEFORE_OPEN: DayPrices = { ...YESTERDAY, open: "—" };

export async function expectDayPrices(app: OpeningApp, currentPrice: number | null, day: DayPrices): Promise<void> {
  const current = app.book.locator(".mw-lr[data-current]");
  if (currentPrice === null) await expect(current).toHaveCount(0);
  else await expect(current).toHaveAttribute("data-price", String(currentPrice));
  for (const window of [app.book, app.order]) {
    const info = (label: string): Locator => window.locator(`[data-testid="ladder-info"][data-label="${label}"] b`);
    await expect(info("시가")).toHaveText(day.open);
    await expect(info("기준가")).toHaveText(day.previousClose);
    await expect(info("거래량")).toHaveText(day.volume);
    await expect(info("거래대금")).toHaveText(day.tradedValue);
  }
}

export async function expectBlankLadders(app: OpeningApp, day: DayPrices = YESTERDAY_BEFORE_OPEN): Promise<void> {
  await expectDayPrices(app, null, day);
  for (const ladder of ladders(app)) {
    await expect(ladder.locator(".mw-lr")).toHaveCount(LEVELS * 2);
    await expect(ladder.locator(".mw-lr[data-price]")).toHaveCount(0);
    await expect(ladder.locator(".mw-lr .mw-qty-value")).toHaveCount(0);
  }
}

export async function expectNoQuantities(app: OpeningApp): Promise<void> {
  for (const ladder of ladders(app)) await expect(ladder.locator(".mw-lr .mw-qty-value")).toHaveCount(0);
}

export async function expectFilledLadders(app: OpeningApp, bestAsk: number, bestBid: number): Promise<void> {
  for (const ladder of ladders(app)) {
    await expect(ladder.locator(".mw-lr .mw-qty-value")).toHaveCount(LEVELS * 2);
    await expect(ladder.locator(`.mw-lr[data-price="${bestAsk}"] .mw-qty[data-side="ask"] .mw-qty-value`)).toHaveText("100");
    await expect(ladder.locator(`.mw-lr[data-price="${bestBid}"] .mw-qty[data-side="bid"] .mw-qty-value`)).toHaveText("100");
  }
}

export function sendBook(app: Pick<OpeningApp, "kiwoom">, clock: string, bestBid: number, expected: number | null, code = ETF, previousClose?: number): void {
  const values: Record<string, string> = { "21": clock.replaceAll(":", ""), "121": "5500", "125": "5500" };
  if (expected !== null) Object.assign(values, { "23": String(expected), "24": "1200" });
  if (expected !== null && previousClose !== undefined) {
    const change = expected > previousClose ? `+${expected - previousClose}` : String(expected - previousClose);
    Object.assign(values, { "200": change, "291": String(expected), "292": "1200", "294": change });
  }
  for (let depth = 0; depth < LEVELS; depth += 1) {
    values[String(41 + depth)] = `+${bestBid + TICK * (depth + 1)}`;
    values[String(51 + depth)] = `+${bestBid - TICK * depth}`;
    values[String(61 + depth)] = String(100 * (depth + 1));
    values[String(71 + depth)] = String(100 * (depth + 1));
  }
  sendTo(app.kiwoom, KEY_ONE.appKey, JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item: `${code}_AL`, values }] }));
}

export interface DayTrade {
  readonly previousClose?: number;
  readonly open?: number;
  readonly exchange?: "KRX" | "NXT";
}

export function sendTrade(app: Pick<OpeningApp, "kiwoom">, clock: string, price: number, dayVolume: number, { previousClose = LAST_PRICE, open, exchange = "KRX" }: DayTrade = {}): void {
  const values: Record<string, string> = { "20": clock.replaceAll(":", ""), "10": `+${price}`, "11": String(price - previousClose), "13": String(dayVolume), "14": String(Math.round((price * dayVolume) / 1_000_000)), "15": "+10", "9081": exchange };
  if (open !== undefined) values["16"] = `+${open}`;
  sendTo(app.kiwoom, KEY_ONE.appKey, JSON.stringify({ trnm: "REAL", data: [{ type: "0B", item: `${ETF}_AL`, values }] }));
}

interface HubTrade {
  readonly atMs: number;
  readonly price: number;
  readonly previousClose: number;
  readonly venue?: FeedVenue;
}

export function hubTrade(hub: FakeFeedHub, symbol: string, { atMs, price, previousClose, venue = "combined" }: HubTrade): void {
  const data = { atMs, price, previousClose, open: previousClose, high: price, low: previousClose, volume: 2_500_000, tradedWon: 88_500_000_000 };
  hub.push({ channel: "quote", venue, symbol }, { channel: "quote", data });
}

export function hubDayBar(hub: FakeFeedHub, symbol: string, coveredFromMs: number, startMs: number, price: number, volume: number): void {
  const bar = { startMs, open: price, high: price, low: price, close: price, volume };
  hub.push({ channel: "bars", venue: "combined", symbol }, { channel: "bars", data: { coveredFromMs, bars: [bar] } });
}

export function hubExpected(hub: FakeFeedHub, symbol: string, atMs: number, price: number, previousClose: number): void {
  hub.push({ channel: "expected", venue: "combined", symbol }, { channel: "expected", data: { atMs, price, previousClose } });
}

export async function captureOpening(app: Pick<OpeningApp, "page">, name: string): Promise<void> {
  const folder = process.env.VALLY_E2E_SHOTS;
  if (folder) await app.page.screenshot({ path: `${folder}/${name}.png` });
}
