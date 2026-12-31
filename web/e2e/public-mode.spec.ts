import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, windowHeaderById, type Scenario } from "./harness";
import { serveEmptyProgramTrades, serveEmptyTrades } from "./fixtures/empty-trades";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { answer, timingAnswer } from "./fixtures/backtest-data";
import { APP_ORIGIN, KeyOwnerDesk, OrderAuditDesk, showDirectMeta } from "./fixtures/direct-app";
import { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { clickVaultButton, SyntheticGateway, VAULT_ORIGIN, waitVaultFrame } from "./fixtures/vault";
import { ACCOUNT } from "./fixtures/vault-engine";
import { connectAccountFromSettings, newAccountButton, openKeyStartFromMenu, openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;

function listenerOnlyForbidden(scenario: Scenario) {
  const forbidden = scenario.requests.map(pathOf).filter((p) => p.startsWith("/api/system/") || p.startsWith("/api/account") || p.startsWith("/api/trading/"));
  expect(forbidden).toEqual([]);
  expect(scenario.live.opened).toBe(0);
}

test("Google·네이버 단추는 브라우저 로그인 시작 경로로 최상위 이동하고 로그인 전에는 금지 API를 부르지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/chart");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  expect(scenario.requests.filter((r) => pathOf(r) === "/v1/session")).toHaveLength(1);
  listenerOnlyForbidden(scenario);

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const started = page.waitForRequest((request) => pathOf(request) === "/v1/session/google/start");
  await page.getByRole("button", { name: "Google로 로그인" }).click();
  const request = await started;
  expect(request.isNavigationRequest()).toBe(true);
  expect(request.frame()).toBe(page.mainFrame());
  expect(request.method()).toBe("GET");
});

test("로그인 뒤 차트·순위 창·히트맵이 금지 경로 호출 없이 동작한다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  serveRankings(scenario, { rows: () => rankingRows(30), pageSize: 30 });
  await page.goto("/chart");
  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  expect(scenario.requests.map(pathOf)).toContain("/api/bars");
  await expect(page.getByTestId("key-gate")).toHaveCount(0);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?map=themes");
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).locator('.hm-tile[data-code="005930"]')).toHaveAccessibleName("삼성전자 +2.00%");
  listenerOnlyForbidden(scenario);
});

const documentWrites = (scenario: Scenario) => scenario.requests.filter((r) => r.method() !== "GET").map((r) => `${r.method()} ${pathOf(r)}`);
const watchlistSymbols = (scenario: Scenario) => (scenario.publicMode.documents.body("watchlists", "main") as { lists: { groups: { symbols: string[] }[] }[] }).lists[0]!.groups.flatMap((group) => group.symbols);

test("관심종목 저장은 /v1/documents로 가고 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["005930", "086520", "000660"] }] });
  const rows = () => page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  await page.goto("/chart");
  await expect.poll(rows).toEqual(["005930", "086520", "000660"]);
  await page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="000660"] [data-main]').press("Alt+ArrowUp");
  await pollSaved(() => watchlistSymbols(scenario)).toEqual(["005930", "000660", "086520"]);
  expect(documentWrites(scenario)).toContain("PUT /v1/documents/watchlists/main");
  expect(documentWrites(scenario).filter((w) => w.includes("/api/"))).toEqual([]);

  await page.reload();
  await expect.poll(rows).toEqual(["005930", "000660", "086520"]);
});

test("히트맵 테마는 revision이 든 HeatmapThemes 본문 그대로 heatmap_themes 문서에 저장된다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: ["005930", "000660", "028260"] }] });
  await page.goto("/heatmap?view=list&sort=rate");
  const list = page.getByRole("main", { name: "히트맵", exact: true }).getByRole("region", { name: "반도체 목록" });
  const rowOf = (code: string) => list.locator(`.hm-list-row[data-code="${code}"]`);
  await rowOf("000660").dragTo(rowOf("028260"), { targetPosition: { x: 40, y: 2 } });
  await pollSaved(() => scenario.publicMode.documents.body("heatmap_themes", "main")).toMatchObject({ themes: [{ id: "chips", name: "반도체", symbols: ["000660", "028260", "005930"] }] });
  const body = scenario.publicMode.documents.body("heatmap_themes", "main") as { revision: number };
  expect(body.revision).toBeGreaterThan(100);
  expect(documentWrites(scenario)).toContain("PUT /v1/documents/heatmap_themes/main");
  expect(documentWrites(scenario).filter((w) => w.includes("/api/"))).toEqual([]);
});

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };

function marketWindowsLayout(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
    { id: "order", link: "a", kind: "order", venue: "krx" },
  ];
  const group = (id: string, tab: string) => ({ kind: "group" as const, id, tabs: [tab], active: tab });
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: { kind: "split", dir: "row", ratio: 0.4, first: group("g1", "cell-0"), second: { kind: "split", dir: "row", ratio: 0.33, first: group("g2", "book"), second: { kind: "split", dir: "row", ratio: 0.5, first: group("g3", "trades"), second: group("g4", "order") } } },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });
}

test("차트·호가·체결 창은 /api/ws 없이 REST를 되풀이해 읽고 키가 없는 주문 창은 호가와 키 안내 한 줄을 보인다", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await showDirectMeta(context, await SyntheticGateway.install(context, APP_ORIGIN));
  scenario.on("/v1/orders/ledger", () => ({ body: { version: 0, open: [], claimed: [], results: [] } }));
  let bid = 70_000;
  let bidQuantity = 20;
  scenario.on((url) => url.pathname === "/api/symbols/005930/order-book", () => ({
    body: { symbol: "005930", asks: [{ price: bid + 100, quantity: 10 }], bids: [{ price: bid, quantity: bidQuantity }], totalAskQuantity: 10, totalBidQuantity: bidQuantity, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  }));
  let prints = [{ time: "09:59:50", price: 70_000, quantity: 5, exchange: null }];
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({ body: { symbol: "005930", venue: "combined", trades: prints, skippedRows: 0 } }));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  marketWindowsLayout(scenario);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");

  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("key-gate")).toHaveCount(1);
  await expect(page.getByTestId("key-gate")).toContainText("주문하려면 증권사 키를 연결하세요");
  await expect(page.getByTestId("key-gate").getByRole("button", { name: "키 연결하기" })).toBeVisible();
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  const order = page.getByTestId("order-window");
  await expect(order.getByTestId("price-ladder")).toContainText("70,000");
  await expect(order.getByTestId("order-total-bid")).toHaveText("20");
  await expect(page.getByTestId("trade-row")).toHaveCount(1);

  bid = 70_500;
  bidQuantity = 35;
  prints = [{ time: "10:00:01", price: 70_600, quantity: 3, exchange: null }, ...prints];
  await expect(page.getByTestId("trade-row")).toHaveCount(2);
  await expect(page.getByTestId("book-window")).toContainText("70,500");
  await expect(order.getByTestId("price-ladder")).toContainText("70,500");
  await expect(order.locator('.mw-lr[data-price="70500"] .mw-qty[data-side="bid"]')).toHaveText("35");
  await expect(order.getByTestId("order-total-bid")).toHaveText("35");
  expect(scenario.requests.map(pathOf).filter((p) => p === "/api/symbols/005930/trades").length).toBeGreaterThan(1);
  listenerOnlyForbidden(scenario);
});

test("키가 없는 290px 주문 창은 잔고·수량 줄 없이 안내를 한 줄로 보이고 주문 칸을 누르면 안내를 강조한다", async ({ page, context, scenario }, testInfo) => {
  scenario.publicMode.enable(SESSION);
  await showDirectMeta(context, await SyntheticGateway.install(context, APP_ORIGIN));
  scenario.on("/v1/orders/ledger", () => ({ body: { version: 0, open: [], claimed: [], results: [] } }));
  const level = (price: number, quantity: number) => ({ price, quantity });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: { symbol: "005930", asks: Array.from({ length: 10 }, (_, i) => level(70_100 + i * 100, 10 + i)), bids: Array.from({ length: 10 }, (_, i) => level(70_000 - i * 100, 20 + i)), totalAskQuantity: 145, totalBidQuantity: 245, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  });
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({ body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } }));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  marketWindowsLayout(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: layout.windows.filter((window) => window.id === "cell-0" || window.id === "order"),
    placement: { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0, y: 0, w: 0.4, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.3, h: 0.9 } }, order: ["cell-0", "order"] } },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");

  const order = page.getByTestId("order-window");
  const gate = order.getByTestId("key-gate");
  const connect = gate.getByRole("button", { name: "키 연결하기" });
  await expect(order.locator(".mw-lr")).toHaveCount(20);
  await expect(gate.getByText("주문하려면 증권사 키를 연결하세요")).toBeVisible();
  for (const hidden of ["order-account", "order-quantity-row", "summary-buyable", "account-label", "order-total-sell", "order-total-buy", "order-gate"]) await expect(page.getByTestId(hidden)).toHaveCount(0);
  await page.locator('[data-canvas-window="order"]').screenshot({ path: testInfo.outputPath("keyless-order.png") });

  const buyCell = order.locator('[data-order-cell][data-side="buy"][data-price="70000"]');
  await expect(buyCell).toHaveAttribute("data-disabled", "");
  const tintOf = (side: "buy" | "sell") => order.locator(`[data-order-cell][data-side="${side}"]:not([data-empty])`).first().evaluate((element) => getComputedStyle(element).backgroundImage.match(/[\d.]+/g)!.slice(0, 3).map(Number));
  const [buyRed, , buyBlue] = await tintOf("buy");
  const [sellRed, , sellBlue] = await tintOf("sell");
  expect(buyRed).toBeGreaterThan(buyBlue!);
  expect(sellBlue).toBeGreaterThan(sellRed!);
  await buyCell.dblclick();
  await expect(gate).toHaveAttribute("data-nudged", "");
  await expect(gate).not.toHaveAttribute("data-nudged");
  await buyCell.click({ button: "right" });
  await expect(page.getByText("미체결 모두 취소")).toHaveCount(0);

  await page.locator('[data-canvas-window="order"]').evaluate((element: HTMLElement) => { element.style.width = "290px"; });
  await expect(gate.getByText("주문은 키 연결 후")).toBeVisible();
  await expect(gate.getByText("주문하려면 증권사 키를 연결하세요")).toBeHidden();
  const [row, button] = [await gate.boundingBox(), await connect.boundingBox()];
  expect(row!.width).toBeLessThanOrEqual(290);
  expect(row!.height).toBeLessThanOrEqual(44);
  expect(button!.x + button!.width).toBeLessThanOrEqual(row!.x + row!.width);
  expect(await connect.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.locator('[data-canvas-window="order"]').screenshot({ path: testInfo.outputPath("keyless-order-290.png") });
  listenerOnlyForbidden(scenario);
});

test("공개 모드에서 관심종목 현재가는 60초가 지나도 한 번만 받고, 히트맵 보드만 장중에 다시 받으며 /api/quotes는 폴링하지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["005930"] }] });
  let price = 50_000;
  scenario.on((url) => url.pathname === "/api/quotes", () => ({
    body: [{ symbol: "005930", price, change: price - 51_000, changeRate: ((price - 51_000) / 51_000) * 100, volume: 1_300_000, t: 1794186000, source: "polled", venue: "combined" }],
  }));
  const stockQuoteCalls = () =>
    scenario.requests.filter((request) => {
      const url = new URL(request.url());
      return url.pathname === "/api/quotes" && (url.searchParams.get("symbols") ?? "").split(",").includes("005930");
    });
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  const row = page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="005930"]');
  await expect(row).toContainText("50,000");
  await expect(row).not.toContainText("실시간");
  expect(stockQuoteCalls()).toHaveLength(1);

  price = 51_500;
  await page.clock.runFor(60_000);
  expect(stockQuoteCalls()).toHaveLength(1);
  await expect(row).toContainText("50,000");

  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?map=themes");
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).locator('.hm-tile[data-code="005930"]')).toHaveAccessibleName("삼성전자 +2.00%");
  const boardCalls = () => scenario.requests.map(pathOf).filter((p) => p === "/api/heatmap/board").length;
  expect(boardCalls()).toBe(1);
  expect(stockQuoteCalls()).toHaveLength(1);

  await page.clock.runFor(5_000);
  await expect.poll(boardCalls).toBe(2);
  await page.clock.runFor(5_000);
  await expect.poll(boardCalls).toBe(3);
  expect(stockQuoteCalls()).toHaveLength(1);
  listenerOnlyForbidden(scenario);
});

test("공개 모드 첫 로그인 뒤 데스크톱은 /의 시장을 보이고 설정 창은 저절로 열리지 않으며 키 등록 시작에서 직결 연결까지 이어진다", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
  const audits = await OrderAuditDesk.install(context, VAULT_ORIGIN);
  await KeyOwnerDesk.install(context);
  try {
    kiwoom.accounts = { "SYNTH-PUBLIC-APPKEY-01": ACCOUNT };
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: `${kiwoom.connectSources} https://api.ipify.org`, auditUrl: audits.url };
    await showDirectMeta(context, gateway);
    await context.addInitScript(() => {
      sessionStorage.setItem("vv.login-started", "1");
    });

    await page.goto("/chart");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBeNull();

    const settings = await openKeyStartFromMenu(page);
    await newAccountButton(settings).click();
    await expect(settings).not.toContainText("금고 iframe");
    await expect(settings.getByText(VAULT_ORIGIN)).toBeHidden();
    const frame = await waitVaultFrame(settings, "add");
    await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-PUBLIC-APPKEY-01");
    await frame.getByLabel("시크릿").fill("SYNTH-PUBLIC-SECRET-01");
    await clickVaultButton(settings, "add", "키움 키 저장");

    await expect(settings.getByTestId("direct-key-state")).toHaveText("연결됨");
    expect(await settings.innerText()).not.toContain("게이트웨이");
    expect(gateway.gatewayRequests).toEqual([]);
    await settings.getByRole("button", { name: "닫기" }).first().click();
    await expect(settings).toHaveCount(0);
    listenerOnlyForbidden(scenario);
  } finally {
    await audits.stop();
    await kiwoom.stop();
  }
});

test("공개 모드 매매 복기는 준비 중 안내를 보이고 주문 창 키 안내 카드에서 연결·주문까지 마칠 수 있다", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  marketWindowsLayout(scenario);
  scenario.on((url) => url.pathname === "/api/symbols/005930/order-book", () => ({
    body: { symbol: "005930", asks: [{ price: 70_100, quantity: 10 }], bids: [{ price: 70_000, quantity: 20 }], totalAskQuantity: 10, totalBidQuantity: 20, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  }));
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({ body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } }));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
  const audits = await OrderAuditDesk.install(context, VAULT_ORIGIN);
  await KeyOwnerDesk.install(context);
  try {
    kiwoom.accounts = { "SYNTH-PUBLIC-APPKEY-02": ACCOUNT };
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: `${kiwoom.connectSources} https://api.ipify.org`, auditUrl: audits.url };
    await showDirectMeta(context, gateway);

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/journal");
    const journalNotice = page.getByTestId("journal-page").getByTestId("journal-no-keys");
    await expect(journalNotice).toContainText("증권사 키를 등록하면 매매 복기를 볼 수 있습니다");
    await expect(page.getByTestId("journal-page").getByTestId("key-gate")).toHaveCount(0);

    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const orderGate = page.getByTestId("key-gate");
    await expect(orderGate).toContainText("주문하려면 증권사 키를 연결하세요");
    await orderGate.getByRole("button", { name: "키 연결하기" }).click();
    await connectAccountFromSettings(page);

    const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
    const frame = await waitVaultFrame(settings, "add");
    await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-PUBLIC-APPKEY-02");
    await frame.getByLabel("시크릿").fill("SYNTH-PUBLIC-SECRET-02");
    await clickVaultButton(settings, "add", "키움 키 저장");

    await expect(settings.getByRole("heading", { name: "증권사 · 계좌", level: 2 })).toBeVisible();
    expect(gateway.gatewayRequests).toEqual([]);
    await settings.getByRole("button", { name: "닫기" }).first().click();
    await expect(settings).toHaveCount(0);
    await expect(page.getByTestId("key-gate")).toHaveCount(0);
    listenerOnlyForbidden(scenario);
  } finally {
    await audits.stop();
    await kiwoom.stop();
  }
});

test("공개 모드 첫 진입은 삼성전자·연동 A·기본 지표 6개를 열고 시스템 설정 일반 탭에서 색상·밀도를 바꿀 수 있다", async ({ page, scenario }) => {
  scenario.documents.deleteLayout(DEFAULT_LAYOUT_ID);
  scenario.publicMode.enable(SESSION);
  serveEmptyTrades(scenario);
  serveEmptyProgramTrades(scenario);
  serveRankings(scenario, { rows: () => rankingRows(10), pageSize: 10 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page)).toHaveAttribute("aria-label", /삼성전자/);
  await expect(cell(page).locator("[data-indicator-row]")).toHaveCount(1);
  await expect(cell(page).locator("[data-indicator-row]", { hasText: "거래량" })).toHaveCount(1);
  await expect(cell(page).locator('[data-indicator-group="ma:sma"] [data-indicator-group-item]')).toHaveCount(5);
  for (const winId of ["cell-0", "order", "trades", "program", "watchlist"]) {
    await expect(windowHeaderById(page, winId).locator(".link-dot")).toHaveAccessibleName("연동 그룹: 1");
  }

  await openSystemSettings(page);
  const dlg = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("tab", { name: /^화면/ })).toHaveAttribute("aria-selected", "true");

  const themeSection = dlg.getByRole("region", { name: "화면 색상" });
  await themeSection.getByRole("radio", { name: "화이트" }).click();
  const densitySection = dlg.getByRole("region", { name: "목록 밀도" });
  await densitySection.getByRole("slider", { name: "목록 밀도" }).fill("1");

  await expect.poll(() =>
    page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      density: document.documentElement.dataset.density,
    })),
  ).toEqual({ theme: "light", density: "nano" });

  await page.keyboard.press("Escape");
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() =>
    page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      density: document.documentElement.dataset.density,
    })),
  ).toEqual({ theme: "light", density: "nano" });
  listenerOnlyForbidden(scenario);
});

test("공개 모드에서 고래 창은 원천 미연결 시 무한 로딩 대신 안내를 보이고 /api/ws를 열지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "whale", link: "a", kind: "whale" },
  ];
  const group = (id: string, tab: string) => ({ kind: "group" as const, id, tabs: [tab], active: tab });
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: { kind: "split", dir: "row", ratio: 0.5, first: group("g1", "cell-0"), second: group("g2", "whale") },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");

  const win = page.getByTestId("whale-window");
  await expect(win).toBeVisible();
  await expect(win.getByRole("status", { name: "고래 체결을 불러오는 중" })).toHaveCount(0);
  await expect(win).toContainText("고래 체결 원천이 연결되지 않았습니다");
  listenerOnlyForbidden(scenario);
});

test("공개 모드의 백테스트는 로그인 계정으로 실행하고 전략 저장·불러오기·삭제는 strategies 문서로 간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const runs: string[] = [];
  scenario.on("/api/backtest/run", (request) => {
    const body = request.postDataJSON() as { source: string };
    runs.push(body.source);
    return { body: answer(body.source) };
  });
  scenario.on("/api/backtest/timing", () => ({ body: timingAnswer() }));
  scenario.on("/api/backtest/verdict", () => ({ status: 409, body: { error: { code: "conflict", message: "새 실행이 들어와 멈췄습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/backtest");
  await expect(page.locator(".bt-headline-title")).toBeVisible();
  expect(runs.length).toBeGreaterThan(0);

  await page.getByRole("group", { name: "전략", exact: true }).getByRole("button", { name: "전략 코드" }).click();
  await page.getByRole("textbox", { name: "전략 코드" }).click();
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status").filter({ hasText: /[을를] 저장했습니다/ })).toBeVisible();
  await pollSaved(() => scenario.publicMode.documents.body("strategies", firstStrategyId(scenario))).toMatchObject({ revision: expect.any(Number), lastRun: expect.anything() });
  expect(documentWrites(scenario).filter((write) => write.includes("/api/strategies"))).toEqual([]);
  expect(documentWrites(scenario).some((write) => /^PUT \/v1\/documents\/strategies\/[\w-]+$/.test(write))).toBe(true);

  await page.getByRole("button", { name: /^내 전략/ }).click();
  const saved = page.getByRole("list", { name: "저장한 전략" });
  await expect(saved.getByRole("listitem")).toHaveCount(1);
  await saved.getByRole("button", { name: /지우기/ }).first().click();
  await saved.getByRole("button", { name: /지우기/ }).first().click();
  await expect(saved.getByRole("listitem")).toHaveCount(0);
  expect(documentWrites(scenario).some((write) => /^DELETE \/v1\/documents\/strategies\/[\w-]+$/.test(write))).toBe(true);
  listenerOnlyForbidden(scenario);
});

function firstStrategyId(scenario: Scenario): string {
  const put = scenario.requests.find((request) => request.method() === "PUT" && pathOf(request).startsWith("/v1/documents/strategies/"));
  return put === undefined ? "" : pathOf(put).slice("/v1/documents/strategies/".length);
}

test("공개 모드에서 백테스트가 한도(429)·대기열(503)에 걸리면 안내 문장을 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const retryAt = Math.floor(Date.parse("2026-11-09T10:00:30+09:00") / 1000);
  const refused = (status: number, message: string) => ({ status, headers: { "retry-after": "30" }, body: { error: { code: "kiwoom_unavailable", message, reason: "rate_limited", retryAt, manualActionRequired: false } } });
  scenario.on("/api/backtest/run", () => refused(429, "백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요"));
  scenario.on("/api/backtest/verdict", () => refused(503, "백테스트 판정 대기열이 가득 찼습니다. 잠시 뒤 다시 실행하세요"));
  await page.goto("/backtest");
  await expect(page.getByRole("alert").filter({ hasText: "백테스트 실행이 너무 잦습니다" })).toContainText(/\d+초 뒤 가능/);
  expect(scenario.requests.map(pathOf).filter((path) => path.startsWith("/api/strategies"))).toEqual([]);
});
