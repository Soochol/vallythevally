import type { BrowserContext, Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { SUNSET_TITLE } from "../src/features/sunset/copy";
import { TOSS_AUTH_REVOKED_TEXT, watchlistCapToast, watchlistOverCapNotice } from "../src/vault-client/directFeedCopy";
import {
  ACCOUNT_NUMBER as KIWOOM_ACCOUNT,
  APP_ORIGIN,
  CODE,
  hubStreams,
  KeyOwnerDesk,
  kstMs,
  marketLayout,
  OrderAuditDesk,
  PUBLIC_SESSION,
  registeredSymbols,
  routeHubTickets,
  seedVaultKeys,
  showDirectMeta,
} from "./fixtures/direct-app";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { seedHeatmapThemes } from "./fixtures/heatmap-data";
import { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { SyntheticTossBridge, TOSS_ACCOUNT_NO, TOSS_ACCOUNT_SEQ } from "./fixtures/toss-bridge";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { KEY_ONE, userTail } from "./fixtures/vault-engine";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, shellAlert, test as base, type Scenario } from "./harness";
import { BASE, cellAt, openOrderWindow, orderConnected, pinQuote, win } from "./order-window";
import { openSystemSettings } from "./system-menu";

const TOSS_KEY = {
  label: "토스 계좌",
  appKey: "SYNTH-TOSS-CLIENT-ID-01",
  appSecret: "SYNTH-TOSS-CLIENT-SECRET-01",
};

const NON_QUOTA_CHANNELS = new Set(["index", "vi", "whales"]);

const test = base.extend<{
  tossBridge: SyntheticTossBridge;
  kiwoom: SyntheticKiwoom;
  hub: FakeFeedHub;
  audits: OrderAuditDesk;
  owners: KeyOwnerDesk;
  vaultGateway: SyntheticGateway;
}>({
  tossBridge: async ({ context }, use) => {
    const bridge = await SyntheticTossBridge.start(VAULT_ORIGIN);
    await context.route(`http://127.0.0.1:${bridge.port}/**`, (route) => route.continue());
    await use(bridge);
    await bridge.stop();
  },
  kiwoom: async ({ context }, use) => {
    const server = await SyntheticKiwoom.start(VAULT_ORIGIN);
    await context.route(`https://127.0.0.1:${server.port}/**`, (route) => route.continue());
    await use(server);
    await server.stop();
  },
  hub: async ({ context, vaultGateway }, use) => {
    void vaultGateway;
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await routeHubTickets(context, hub);
    await context.routeWebSocket((url) => url.href.startsWith(hub.url), (ws) => {
      ws.connectToServer();
    });
    await use(hub);
    await hub.close();
  },
  audits: async ({ context }, use) => {
    const desk = await OrderAuditDesk.install(context, VAULT_ORIGIN);
    await use(desk);
    await desk.stop();
  },
  owners: async ({ context, audits }, use) => {
    const desk = await KeyOwnerDesk.install(context);
    desk.orderVersion = () => audits.version;
    await use(desk);
  },
  vaultGateway: async ({ context, audits, owners, kiwoom }, use) => {
    void owners;
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.direct = true;
    gateway.brokerEndpoints = {
      restUrl: kiwoom.restUrl,
      wsUrl: kiwoom.wsUrl,
      connectSources: `${kiwoom.restUrl} ${kiwoom.wsUrl}`,
      auditUrl: audits.url,
    };
    await use(gateway);
  },
});

async function installDesktopShell(context: BrowserContext, bridge: SyntheticTossBridge): Promise<void> {
  await context.addInitScript(
    ({ port, ticket }) => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          invoke: async (command: string) => {
            if (command === "shell_info") {
              return {
                version: "0.2.0",
                kisBridgePort: port,
                kisBridgeTicket: ticket,
                tossBridgePort: port,
                tossBridgeTicket: ticket,
              };
            }
            throw new Error(`unexpected command: ${command}`);
          },
        },
        configurable: true,
        writable: true,
      });
    },
    { port: bridge.port, ticket: bridge.ticket },
  );
}

function makeCodes(prefix: number, count: number): string[] {
  return Array.from({ length: count }, (_, index) => String(prefix + index));
}

function registerSymbols(scenario: Scenario, codes: readonly string[]): void {
  const known = new Set(scenario.market.symbols.map((symbol) => symbol.code));
  for (const code of codes) {
    if (known.has(code)) continue;
    known.add(code);
    scenario.market.symbols.push({ code, name: `종목${code}`, kind: "common", market: "kospi", nxtEnabled: false });
  }
}

function servePolledQuotes(scenario: Scenario, codes: readonly string[]): void {
  const prices = new Map<string, number>(codes.map((code, index) => [code, 10_000 + index * 100]));
  const quotedAt = kstMs("09:59:50") / 1000;
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      const body: Quote[] = requested.map((symbol) => ({
        symbol,
        price: prices.get(symbol) ?? 70_000,
        change: 0,
        changeRate: 0,
        volume: 1_000_000,
        t: quotedAt,
        source: "polled",
        venue: "combined",
      }));
      return { body };
    },
  );
}

function seedNormalOrderLayout(scenario: Scenario): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } },
    { id: "normal-order", link: "a", kind: "normal_order" },
  ];
  const rects = {
    "cell-0": { x: 0.01, y: 0.01, w: 0.35, h: 0.45 },
    "normal-order": { x: 0.38, y: 0.01, w: 0.35, h: 0.85 },
  };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: null, canvas: { rects, order: ["cell-0", "normal-order"] } },
    revision: layout.revision + 1,
  });
  const ui = scenario.documents.uiState();
  const prefs = (ui.prefs ?? {}) as Record<string, unknown>;
  const orderSettings = (prefs.orderSettings ?? {}) as Record<string, unknown>;
  scenario.documents.saveUiState({
    ...ui,
    placementMode: "canvas",
    prefs: { ...prefs, orderSettings: { ...orderSettings, confirmOrders: false } },
  });
  pinQuote(scenario, CODE, BASE);
  scenario.on(
    (url) => url.pathname === `/api/symbols/${CODE}/trades`,
    () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }),
  );
  const levels = (from: number, step: number, quantity: number) =>
    Array.from({ length: 10 }, (_, index) => ({ price: from + step * index, quantity }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, {
    body: {
      symbol: CODE,
      asks: levels(BASE + 100, 100, 20),
      bids: levels(BASE, -100, 20),
      totalAskQuantity: 200,
      totalBidQuantity: 200,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: {
      symbol: CODE,
      upperLimit: 91_000,
      lowerLimit: 49_000,
      marketCap: null,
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
  });
}

function activeHubStockSymbols(hub: FakeFeedHub): Set<string> {
  const symbols = new Set<string>();
  for (const stream of hubStreams(hub)) {
    const [channel, , symbol] = stream.split("|");
    if (!channel || !symbol || NON_QUOTA_CHANNELS.has(channel)) continue;
    symbols.add(symbol);
  }
  return symbols;
}

function normalWin(page: Page) {
  return page.getByTestId("normal-order-window");
}

test("앱에서 토스 지정가·시장가·정정·전량취소와 capability 제한, personal:order 실시간 갱신이 동작한다", async ({
  page,
  context,
  scenario,
  tossBridge,
  vaultGateway,
  audits,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);
  seedNormalOrderLayout(scenario);
  await seedVaultKeys(page, [{ broker: "toss", ...TOSS_KEY }]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => tossBridge.restRequests.some((req) => req.path === "/oauth2/token")).toBe(true);
  await expect.poll(() => tossBridge.restRequests.some((req) => req.path === "/api/v1/accounts")).toBe(true);
  await expect.poll(() => tossBridge.sockets.some((sock) => sock.declarations.length > 0)).toBe(true);

  const nw = normalWin(page);
  await expect(nw).toBeVisible();
  await expect(page.getByTestId("order-lock-band")).toHaveCount(0);
  await expect(nw).toHaveAttribute("data-writable", "");
  await expect(nw).toHaveAttribute("data-venue", "combined");
  await expect(page.getByTestId("account-label")).toContainText(`****-**${userTail(TOSS_ACCOUNT_NO)}`);

  await expect(nw.getByTestId("normal-order-type-limit")).toBeEnabled();
  await expect(nw.getByTestId("normal-order-type-market")).toBeEnabled();
  await expect(nw.getByTestId("normal-order-type-best_limit")).toBeDisabled();
  await expect(nw.getByTestId("normal-order-type-after_hours_close")).toBeDisabled();

  await page.getByTestId("order-settings-button").click();
  await expect(page.getByTestId("order-settings").getByRole("group", { name: "주문 경로" }).getByRole("button")).toHaveText(["SOR"]);
  await page.keyboard.press("Escape");

  await nw.getByTestId("summary-buyable").click();
  await expect(page.getByTestId("funds-credit")).toBeDisabled();
  await page.keyboard.press("Escape");

  await nw.getByTestId("normal-order-qty-input").fill("2");
  await nw.getByTestId("normal-order-submit").click();
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.method === "POST" && req.path === "/api/v1/orders").length).toBe(1);
  const limitReq = tossBridge.restRequests.find((req) => req.method === "POST" && req.path === "/api/v1/orders")!;
  expect(limitReq.ticket).toBe(tossBridge.ticket);
  expect(limitReq.accountSeq).toBe(String(TOSS_ACCOUNT_SEQ));
  expect(limitReq.body).toMatchObject({ symbol: CODE, side: "BUY", orderType: "LIMIT", quantity: "2", price: String(BASE) });

  await nw.getByTestId("normal-order-type-market").click();
  await nw.getByTestId("normal-order-submit").click();
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.method === "POST" && req.path === "/api/v1/orders").length).toBe(2);
  const marketReq = tossBridge.restRequests.filter((req) => req.method === "POST" && req.path === "/api/v1/orders")[1]!;
  expect(marketReq.body).toMatchObject({ symbol: CODE, side: "BUY", orderType: "MARKET", quantity: "2" });
  expect((marketReq.body as Record<string, unknown>).price).toBeUndefined();

  await nw.getByTestId("normal-order-tab-open").click();
  await expect(nw.getByTestId("normal-order-amend-ord_toss_0001")).toBeVisible();
  await nw.getByTestId("normal-order-amend-ord_toss_0001").click();
  await nw.getByRole("button", { name: "정정가 한 호가 올리기" }).click();
  await nw.getByTestId("normal-order-amend-apply").click();
  await expect.poll(() => tossBridge.restRequests.some((req) => req.method === "POST" && req.path === "/api/v1/orders/ord_toss_0001/modify")).toBe(true);
  const modifyReq = tossBridge.restRequests.find((req) => req.path === "/api/v1/orders/ord_toss_0001/modify")!;
  expect(modifyReq.body).toMatchObject({ orderType: "LIMIT", price: String(BASE + 100), quantity: "2" });

  await expect(nw.getByTestId("normal-order-cancel-ord_mod_0003")).toBeVisible();
  await nw.getByTestId("normal-order-cancel-ord_mod_0003").click();
  await expect.poll(() => tossBridge.restRequests.some((req) => req.method === "POST" && req.path === "/api/v1/orders/ord_mod_0003/cancel")).toBe(true);
  const cancelReq = tossBridge.restRequests.find((req) => req.path === "/api/v1/orders/ord_mod_0003/cancel")!;
  expect(cancelReq.body).toEqual({});
  await expect(nw.getByTestId("normal-order-open-count")).toHaveText("0");

  const socket = tossBridge.liveSocket()!;
  socket.sendPersonalOrder({
    event: "PENDING",
    orderId: "ord_ws_live_01",
    symbol: CODE,
    side: "BUY",
    price: BASE,
    quantity: 5,
    filledQuantity: 0,
  });
  await expect(nw.getByTestId("normal-order-open-count")).toHaveText("1");
  await expect(nw.getByTestId("normal-order-cancel-ord_ws_live_01")).toBeVisible();

  socket.sendPersonalOrder({
    event: "FILL",
    orderId: "ord_ws_live_01",
    symbol: CODE,
    side: "BUY",
    price: BASE,
    quantity: 5,
    filledQuantity: 5,
    averageFilledPrice: BASE,
  });
  await expect(nw.getByTestId("normal-order-open-count")).toHaveText("0");
  expect((audits.of("intent")[0]?.body as { origin?: string }).origin).toBe("app");
});

test("웹의 토스 단독 사용자는 앱 전용 잠금 계좌로 보이고 시세는 정문 REST와 허브로 받는다", async ({
  page,
  context,
  scenario,
  tossBridge,
  hub,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await showDirectMeta(context, vaultGateway);
  await seedVaultKeys(page, [{ broker: "toss", ...TOSS_KEY }]);

  await openOrderWindow(page, scenario, false, "combined", undefined, false, undefined, undefined, false);
  await expect.poll(() => hub.open().length).toBeGreaterThan(0);

  const sunset = page.getByRole("alertdialog", { name: SUNSET_TITLE });
  await expect(sunset).toBeVisible();
  await expect(sunset).toContainText(TOSS_KEY.label);
  await sunset.getByRole("button", { name: "확인" }).click();

  await openSystemSettings(page);
  const tossGroup = page.getByTestId("broker-group-toss");
  await expect(tossGroup).toContainText("주문은 앱에서");
  const row = tossGroup.getByTestId("direct-key-row").filter({ hasText: TOSS_KEY.label });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("data-link", "app_only");
  await expect(row).toContainText("앱에서 연결");
  await page.keyboard.press("Escape");

  expect(tossBridge.restRequests).toEqual([]);
  expect(tossBridge.sockets).toEqual([]);
  await expect(page.getByTestId("relay-limit-chip")).toHaveText("실시간 100종목까지");
  await expect(page.getByRole("region", { name: "주문하려면 증권사 키를 연결하세요" })).toBeVisible();
  await expect.poll(() => hub.messages().some((m) => m.type === "subscribe" && m.symbol === CODE)).toBe(true);
});

test("앱의 토스 단독 사용자는 호가 2건·기타 1건으로 99건 안에서 직결하고 넘친 종목은 허브로 넘기지 않으며 지수·VI·고래·확대한 히트맵 테마는 허브를 쓴다", async ({
  page,
  context,
  scenario,
  tossBridge,
  hub,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);

  const watchStocks = [CODE, ...makeCodes(200001, 102)];
  registerSymbols(scenario, watchStocks);
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "토스관심", symbols: ["IDX:001", ...watchStocks] }],
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...saved.windows.filter((w) => w.kind !== "book" && w.kind !== "whale"),
    { id: "book", link: null, kind: "book", symbol: CODE },
    { id: "whale", link: null, kind: "whale" },
  ];
  scenario.documents.saveLayout({ ...saved, windows, placement: {}, revision: saved.revision + 1 });
  seedHeatmapThemes(
    scenario,
    { "300001": { rate: 1.5, traded: 500_000 } },
    { revision: 100, themes: [{ id: "T1", name: "반도체", symbols: ["300001"] }] },
  );
  servePolledQuotes(scenario, [...watchStocks, "300001"]);

  await seedVaultKeys(page, [{ broker: "toss", ...TOSS_KEY }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();

  await expect
    .poll(() => {
      const decl = tossBridge.liveSocket()?.latestDeclaration() ?? [];
      const orderbooks = decl.find((entry) => entry.type === "orderbook:kr")?.codes ?? [];
      const trades = decl.find((entry) => entry.type === "trade:kr")?.codes ?? [];
      return orderbooks.includes(CODE) && trades.includes(CODE) && trades.length + orderbooks.length > 2;
    })
    .toBe(true);

  const decl = tossBridge.liveSocket()!.latestDeclaration();
  const personal = decl.find((entry) => entry.type === "personal:order")?.codes ?? [];
  const orderbooks = decl.find((entry) => entry.type === "orderbook:kr")?.codes ?? [];
  const trades = decl.find((entry) => entry.type === "trade:kr")?.codes ?? [];
  expect(personal).toEqual([String(TOSS_ACCOUNT_SEQ)]);
  expect(orderbooks).toContain(CODE);
  expect(trades).toContain(CODE);
  expect(trades.length + orderbooks.length).toBeLessThanOrEqual(99);

  tossBridge.liveSocket()!.sendOrderbook(
    CODE,
    [{ price: 72_100, volume: 111 }],
    [{ price: 72_000, volume: 222 }],
  );
  await expect(page.getByTestId("book-total-ask")).toHaveText("111");
  await expect(page.getByTestId("book-total-bid")).toHaveText("222");

  const watch = page.getByRole("complementary", { name: "관심종목" });
  const stockRow = watch.locator(`li[data-code="${CODE}"]`);
  await expect(stockRow).toContainText("10,000");
  tossBridge.liveSocket()!.sendTrade(CODE, 10_500, 120);
  await expect(stockRow).toContainText("10,500");
  await expect(stockRow).toContainText("+5.00%");

  await expect.poll(() => activeHubStockSymbols(hub).size).toBe(0);
  await expect.poll(() => hubStreams(hub).some((stream) => stream === "index|combined|IDX:001")).toBe(true);
  await expect.poll(() => hubStreams(hub).some((stream) => stream.startsWith("vi|"))).toBe(true);

  await activateWindow(page, "고래 체결");
  await expect(page.getByTestId("whale-window")).toBeVisible();
  await expect.poll(() => hubStreams(hub).some((stream) => stream.startsWith("whales|"))).toBe(true);

  await page.goto("/heatmap?zoom=T1");
  await expect.poll(() => hub.messages().some((m) => m.type === "subscribe" && m.channel === "quote" && m.symbol === "300001")).toBe(true);
});

test("토스 단독 사용자는 관심종목 75종목 상한이 적용되며 기존 초과 종목은 유지하고 새 추가만 막는다", async ({
  page,
  context,
  scenario,
  tossBridge,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);

  const existing = makeCodes(100000, 78);
  const extraCode = "100999";
  registerSymbols(scenario, [...existing, extraCode]);
  servePolledQuotes(scenario, [...existing, extraCode]);
  scenario.documents.saveWatchlists({
    revision: 100,
    lists: [{ id: "L", name: "기본", symbols: existing }],
  });

  await seedVaultKeys(page, [{ broker: "toss", ...TOSS_KEY }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => tossBridge.sockets.length).toBeGreaterThan(0);

  await expect(page.getByTestId("watchlist-cap")).toHaveText("78 / 75종목");
  await expect(page.getByTestId("watchlist-over-cap")).toHaveText(watchlistOverCapNotice(75));
  expect(scenario.documents.watchlists().lists[0]?.symbols).toHaveLength(78);

  await page.getByRole("button", { name: "관심종목에 넣기" }).click();
  const dialog = page.getByRole("dialog", { name: "관심종목에 넣을 종목 검색" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("search-watch-cap-notice")).toHaveText(watchlistOverCapNotice(75));
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(extraCode);
  await dialog.getByRole("option").filter({ hasText: extraCode }).click();
  await expect(page.getByRole("status").filter({ hasText: watchlistCapToast(75) })).toBeVisible();
  expect(scenario.documents.watchlists().lists[0]?.symbols).toHaveLength(78);
});

test("토스 WebSocket이 auth-revoked를 보내면 자동 재발급 없이 안내를 보이고 다시 연결을 누를 때만 새 토큰을 발급한다", async ({
  page,
  context,
  scenario,
  tossBridge,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);
  await seedVaultKeys(page, [{ broker: "toss", ...TOSS_KEY }]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.path === "/oauth2/token").length).toBe(1);
  await expect.poll(() => tossBridge.liveSocket() !== undefined).toBe(true);

  await openSystemSettings(page);
  const tossGroup = page.getByTestId("broker-group-toss");
  await expect(tossGroup).toContainText("실시간 99건까지");
  const row = tossGroup.getByTestId("direct-key-row").filter({ hasText: TOSS_KEY.label });
  await expect(row).toContainText("연결됨");

  tossBridge.liveSocket()!.sendAuthRevoked();
  const retryButton = row.getByRole("button", { name: new RegExp(TOSS_AUTH_REVOKED_TEXT) });
  await expect(retryButton).toBeVisible();
  await expect(retryButton).toHaveText(TOSS_AUTH_REVOKED_TEXT);

  await fixedWait(page, 600, "auth-revoked 이후 자동 토큰 재발급이 일어나지 않음을 확인");
  expect(tossBridge.restRequests.filter((req) => req.path === "/oauth2/token")).toHaveLength(1);

  await retryButton.click();
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.path === "/oauth2/token").length).toBe(2);
  await expect.poll(() => tossBridge.liveSocket()?.bearerToken).toBe("SYNTH-TOSS-TOKEN-2");
  await expect(row).toContainText("연결됨");
});

test("키움과 토스를 함께 등록하면 종목 실시간은 키움이 맡고 토스는 personal:order만 구독하며 주문은 고른 증권사로 나간다", async ({
  page,
  context,
  scenario,
  tossBridge,
  kiwoom,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  kiwoom.accounts[KEY_ONE.appKey] = KIWOOM_ACCOUNT;
  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);
  await seedVaultKeys(page, [
    { broker: "kiwoom", ...KEY_ONE },
    { broker: "toss", ...TOSS_KEY },
  ]);

  await openOrderWindow(page, scenario, false, "combined", undefined, false, undefined, undefined, false);

  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect.poll(() => tossBridge.liveSocket()?.latestDeclaration().length ?? 0).toBeGreaterThan(0);

  expect(tossBridge.liveSocket()!.latestDeclaration()).toEqual([
    { type: "personal:order", codes: [String(TOSS_ACCOUNT_SEQ)] },
  ]);

  await activateWindow(page, "호가주문");
  await orderConnected(page);

  const qtyInput = win(page).getByRole("textbox", { name: "수량" });
  await qtyInput.fill("2");

  const accountButton = page.locator('button[data-testid="account-label"]');
  await expect(accountButton).toBeVisible();
  await accountButton.click();
  await page.getByTestId("account-option").filter({ hasText: TOSS_KEY.label }).click();
  await expect(accountButton).toHaveAttribute("title", `${TOSS_KEY.label} · 증권사 3 ****-**${userTail(TOSS_ACCOUNT_NO)}`);
  await expect(win(page)).toHaveAttribute("data-writable", "");

  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.method === "POST" && req.path === "/api/v1/orders").length).toBe(1);
  expect(kiwoom.apiRequests.filter((req) => req.path === "/api/dostk/ordr")).toHaveLength(0);

  await accountButton.click();
  await page.getByTestId("account-option").filter({ hasText: KEY_ONE.label }).click();
  await expect(accountButton).toHaveAttribute("title", `${KEY_ONE.label} · 증권사 1 ****-**${userTail(KIWOOM_ACCOUNT)}`);

  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => kiwoom.apiRequests.filter((req) => req.path === "/api/dostk/ordr").length).toBe(1);
  expect(tossBridge.restRequests.filter((req) => req.method === "POST" && req.path === "/api/v1/orders")).toHaveLength(1);
});

test("토스가 IP를 거절하면 키움 실시간과 주문은 유지되고 토스 묶음만 펼쳐져 다시 연결 한 번으로 복구된다", async ({
  page,
  context,
  scenario,
  tossBridge,
  kiwoom,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  kiwoom.accounts[KEY_ONE.appKey] = KIWOOM_ACCOUNT;
  let blockTossIp = true;
  tossBridge.restAnswer = (record) =>
    blockTossIp && record.path === "/oauth2/token"
      ? { status: 403, body: JSON.stringify({ error: "access_denied", error_description: "IP address not allowed" }) }
      : undefined;

  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);
  await seedVaultKeys(page, [
    { broker: "kiwoom", ...KEY_ONE },
    { broker: "toss", ...TOSS_KEY },
  ]);

  await openOrderWindow(page, scenario, false, "combined", undefined, false, undefined, undefined, false);

  await expect.poll(() => tossBridge.restRequests.filter((req) => req.path === "/oauth2/token").length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect(shellAlert(page)).toHaveText("IP 등록 필요");

  await activateWindow(page, "호가주문");
  await orderConnected(page);
  await expect(page.getByTestId("account-label")).toContainText(`****-**${userTail(KIWOOM_ACCOUNT)}`);
  await expect(win(page)).toHaveAttribute("data-writable", "");
  await win(page).getByRole("textbox", { name: "수량" }).fill("2");
  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => kiwoom.apiRequests.filter((req) => req.path === "/api/dostk/ordr").length).toBe(1);

  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const kiwoomGroup = dialog.getByTestId("broker-group-kiwoom");
  const tossGroup = dialog.getByTestId("broker-group-toss");

  await expect(kiwoomGroup.getByTestId("direct-key-row").filter({ hasText: KEY_ONE.label })).toContainText("연결됨");
  await expect(dialog.getByTestId("broker-ip-panel-kiwoom")).toHaveCount(0);

  const tossRow = tossGroup.getByTestId("direct-key-row").filter({ hasText: TOSS_KEY.label });
  await expect(tossRow).toContainText("IP 등록 필요");
  const tossIpPanel = dialog.getByTestId("broker-ip-panel-toss");
  await expect(tossIpPanel).toBeVisible();
  await expect(tossIpPanel.getByTestId("direct-ip-card")).toHaveText("토스가 이 PC의 IP를 거절했습니다. 등록한 뒤 다시 연결하세요");
  await expect(tossIpPanel).toContainText("설정 > Open API > 허용 IP 관리");
  await expect(tossIpPanel.getByRole("link", { name: "토스 포털 열기" })).toHaveAttribute("href", "https://tossinvest.com");
  const reconnectButton = tossIpPanel.getByRole("button", { name: "다시 연결" });
  await expect(reconnectButton).toBeVisible();

  await dialog.screenshot({ path: "../target/ux-screens/toss-ip-refused.png" });

  await fixedWait(page, 600, "토스 IP 거절 이후 다시 연결을 누르기 전 자동 토큰 재시도가 일어나지 않음을 확인");
  expect(tossBridge.restRequests.filter((req) => req.path === "/oauth2/token")).toHaveLength(1);

  blockTossIp = false;
  await reconnectButton.click();
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.path === "/oauth2/token").length).toBe(2);
  await expect(tossRow).toContainText("연결됨");
  await expect(dialog.getByTestId("broker-ip-panel-toss")).toHaveCount(0);
  await expect(shellAlert(page)).toHaveCount(0);
});

test("토스 키가 401 invalid_client로 거절되면 키 확인 필요를 보이고 IP 패널을 펼치지 않는다", async ({
  page,
  context,
  scenario,
  tossBridge,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  tossBridge.restAnswer = (record) =>
    record.path === "/oauth2/token"
      ? { status: 401, body: JSON.stringify({ error: "invalid_client", error_description: "Client authentication failed." }) }
      : undefined;

  await installDesktopShell(context, tossBridge);
  await showDirectMeta(context, vaultGateway);
  await seedVaultKeys(page, [{ broker: "toss", ...TOSS_KEY }]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => tossBridge.restRequests.filter((req) => req.path === "/oauth2/token").length).toBe(1);

  await expect(shellAlert(page)).toHaveText("키 확인 필요");

  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tossGroup = dialog.getByTestId("broker-group-toss");
  await expect(tossGroup.getByTestId("direct-key-row").filter({ hasText: TOSS_KEY.label })).toContainText("키 확인 필요");
  await expect(dialog.getByTestId("broker-ip-panel-toss")).toHaveCount(0);
});
