import type { Page } from "@playwright/test";
import type { ClientMessage } from "../src/api/generated/ClientMessage";
import type { FeedClientMessage } from "../src/api/generated/contract/FeedClientMessage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { StreamRef } from "../src/feed/protocol";
import { FakeFeedHub, setVisible, showFeedHubMeta } from "./fixtures/feed-hub";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test as base, windowTabs } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const CODE = "005930";
const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: CODE };
const BOOK: StreamRef = { channel: "book", venue: "combined", symbol: CODE };
const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`);

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

function marketWindows(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "trades" && w.kind !== "book"),
    { id: "trades", link: null, kind: "trades", symbol: CODE },
    { id: "book", link: null, kind: "book", symbol: CODE },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }));
}

async function showTab(page: Page, name: RegExp, testId: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await windowTabs(page).getByRole("tab", { name }).click();
  await expect(page.getByTestId(testId)).toBeVisible();
}

const subscribes = (hub: FakeFeedHub, stream: StreamRef) => hub.messages().filter((m): m is Extract<FeedClientMessage, { type: "subscribe" }> => m.type === "subscribe" && m.channel === stream.channel && m.venue === stream.venue && m.symbol === stream.symbol);
const unsubscribes = (hub: FakeFeedHub, stream: StreamRef) => hub.messages().filter((m) => m.type === "unsubscribe" && m.channel === stream.channel && m.symbol === stream.symbol);
const legacyMarketFeeds = (scenario: Scenario) => scenario.live.messages.filter((m: ClientMessage) => m.type === "subscribe_feed" && (m.kind === "trades" || m.kind === "book"));
const rows = (page: Page) => page.getByTestId("trade-row");

test("탭 두 개가 시세 허브 WSS 하나를 나누고, 두 탭의 체결 창이 허브 체결을 그린다", async ({ page, context, scenario, hub }) => {
  marketWindows(scenario);
  await showTab(page, /^체결/, "trades-window");
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
  expect(hub.bindings).toHaveLength(1);
  expect(hub.issued).toHaveLength(1);

  const second = await context.newPage();
  await showTab(second, /^체결/, "trades-window");
  await expect.poll(() => hub.connections.length).toBe(1);
  expect(subscribes(hub, TRADES)).toHaveLength(1);
  expect(hub.issued).toHaveLength(1);

  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:04"), price: 71_400, quantity: 5, side: "sell" }] });
  for (const tab of [page, second]) {
    await expect(rows(tab).first()).toContainText("71,400");
    await expect(rows(tab).first()).toContainText("10:00:04");
  }
  expect(legacyMarketFeeds(scenario)).toEqual([]);
  expect(hub.open()).toHaveLength(1);
});

test("호가 창이 허브 호가를 그린다", async ({ page, scenario, hub }) => {
  marketWindows(scenario);
  const fundamentals = { marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null };
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...fundamentals } });
  const levels = (from: number, step: number, quantity: number) => Array.from({ length: 10 }, (_, i) => ({ price: from + step * i, quantity }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { symbol: CODE, asks: levels(71_500, 100, 10), bids: levels(71_400, -100, 20), totalAskQuantity: 1_000, totalBidQuantity: 3_000, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
  await showTab(page, /^10호가/, "book-window");
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");
  await expect.poll(() => subscribes(hub, BOOK).length).toBe(1);
  hub.push(BOOK, { channel: "book", data: { atMs: at("10:00:05"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765 } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");
  await expect(page.getByTestId("book-total-bid")).toHaveText("8,765");
  expect(legacyMarketFeeds(scenario)).toEqual([]);
});

test("가려진 창의 구독은 내려가고, 다시 보이면 마지막 순번부터 이어 받는다", async ({ page, context, scenario, hub }) => {
  marketWindows(scenario);
  await showTab(page, /^체결/, "trades-window");
  const second = await context.newPage();
  await showTab(second, /^체결/, "trades-window");
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:04"), price: 71_400, quantity: 5, side: "buy" }] });
  await expect(rows(second).first()).toContainText("71,400");

  await setVisible(second, false);
  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:05"), price: 71_500, quantity: 6, side: "buy" }] });
  await expect(rows(page).first()).toContainText("71,500");
  expect(unsubscribes(hub, TRADES)).toHaveLength(0);
  await setVisible(page, false);
  await expect.poll(() => unsubscribes(hub, TRADES).length).toBe(1);

  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:06"), price: 71_600, quantity: 7, side: "buy" }] });
  await setVisible(page, true);
  await expect.poll(() => subscribes(hub, TRADES).at(-1)).toEqual({ type: "subscribe", ...TRADES, resumeAfter: 2, resumeEpoch: hub.epoch });
  expect(hub.connections).toHaveLength(1);
  await expect(rows(page).first()).toContainText("71,600");
});
