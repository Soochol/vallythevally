import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, windowHeaderById, type Scenario } from "./harness";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { answer } from "./fixtures/backtest-data";
import { FakeGateway, showGatewayMeta } from "./fixtures/gateway";
import { GATEWAY_ORIGIN, SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const landing = (page: Page) => page.getByTestId("landing");
const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;

function listenerOnlyForbidden(scenario: Scenario) {
  const forbidden = scenario.requests.map(pathOf).filter((p) => p.startsWith("/api/system/") || p.startsWith("/api/account") || p.startsWith("/api/trading/") || p.startsWith("/api/accumulate"));
  expect(forbidden).toEqual([]);
  expect(scenario.live.opened).toBe(0);
}

test("Google·네이버 단추는 브라우저 로그인 시작 경로로 최상위 이동하고 로그인 전에는 금지 API를 부르지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/");
  await expect(landing(page)).toBeVisible();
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
  await page.goto("/");
  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  expect(scenario.requests.map(pathOf)).toContain("/api/bars");
  await expect(page.getByTestId("key-gate")).toHaveCount(0);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).locator('.hm-list-row[data-code="005930"]')).toContainText("+2.00%");
  await expect(page.getByRole("navigation", { name: "페이지 메뉴" }).getByRole("link", { name: "모으기", exact: true })).toHaveCount(1);
  listenerOnlyForbidden(scenario);
});

const documentWrites = (scenario: Scenario) => scenario.requests.filter((r) => r.method() !== "GET").map((r) => `${r.method()} ${pathOf(r)}`);
const watchlistSymbols = (scenario: Scenario) => (scenario.publicMode.documents.body("watchlists", "main") as { lists: { groups: { symbols: string[] }[] }[] }).lists[0]!.groups.flatMap((group) => group.symbols);

test("관심종목 저장은 /v1/documents로 가고 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["005930", "086520", "000660"] }] });
  const rows = () => page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  await page.goto("/");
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
  await page.goto("/heatmap");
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

test("차트·호가·체결 창은 /api/ws 없이 REST를 되풀이해 읽고 주문 창은 키 안내 카드를 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  let bid = 70_000;
  scenario.on((url) => url.pathname === "/api/symbols/005930/order-book", () => ({
    body: { symbol: "005930", asks: [{ price: bid + 100, quantity: 10 }], bids: [{ price: bid, quantity: 20 }], totalAskQuantity: 10, totalBidQuantity: 20, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  }));
  let prints = [{ time: "09:59:50", price: 70_000, quantity: 5, exchange: null }];
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({ body: { symbol: "005930", venue: "combined", trades: prints, skippedRows: 0 } }));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  marketWindowsLayout(scenario);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/");

  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("key-gate")).toHaveCount(1);
  await expect(page.getByTestId("key-gate")).toContainText("주문하려면 증권사 키를 연결하세요");
  await expect(page.getByTestId("key-gate").getByRole("button", { name: "키 연결하기" })).toBeVisible();
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  await expect(page.getByTestId("trade-row")).toHaveCount(1);

  bid = 70_500;
  prints = [{ time: "10:00:01", price: 70_600, quantity: 3, exchange: null }, ...prints];
  await expect(page.getByTestId("trade-row")).toHaveCount(2);
  await expect(page.getByTestId("book-window")).toContainText("70,500");
  expect(scenario.requests.map(pathOf).filter((p) => p === "/api/symbols/005930/trades").length).toBeGreaterThan(1);
  listenerOnlyForbidden(scenario);
});

test("관심종목 현재가는 /api/ws 없이 /api/quotes를 되풀이해 읽어 바뀐다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["005930"] }] });
  let price = 50_000;
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [{ symbol: "005930", price, change: price - 51_000, changeRate: ((price - 51_000) / 51_000) * 100, volume: 1_300_000, t: 1794186000, source: "realtime", venue: "combined" }] }));
  await page.goto("/");
  const row = page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="005930"]');
  await expect(row).toContainText("50,000");
  price = 51_500;
  await expect(row).toContainText("51,500");
  expect(scenario.requests.map(pathOf).filter((p) => p === "/api/quotes").length).toBeGreaterThan(1);
  listenerOnlyForbidden(scenario);
});

test("모으기 규칙은 기기 키로 서명해 accumulate_rules 문서에 두고, 임대 상태와 새 실행 기록을 보여 준다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  let runs: unknown[] = [];
  scenario.on((url) => url.pathname === "/v1/accumulate/lease", () => ({ body: { expiresAtMs: Date.parse("2026-12-09T00:00:00+09:00"), deviceKey: "AAAA", grantedAtMs: Date.parse("2026-11-09T09:00:00+09:00") } }));
  scenario.on((url) => url.pathname === "/v1/accumulate/runs", () => ({ body: runs }));
  await page.goto("/accumulate");
  const main = page.getByTestId("public-accumulate");
  await expect(main.getByTestId("public-accumulate-lease")).toContainText("까지 켜짐");
  const form = main.getByRole("form", { name: "모으기 규칙 추가" });
  await form.getByLabel("종목 코드").fill("005930");
  await form.getByLabel("계좌 번호").fill("1234567890");
  await form.getByLabel("상한가").fill("80000");
  await form.getByRole("button", { name: "서명해서 추가" }).click();
  await expect(main.getByRole("region", { name: "모으기 규칙" }).locator("li[data-rule-id]")).toHaveCount(1);
  const puts = () => scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r).startsWith("/v1/documents/accumulate_rules/"));
  await pollSaved(() => puts().length).toBe(1);
  const body = puts()[0]!.postDataJSON() as { body: { rule: { symbol: string; priceCapWon: number; basis: { kind: string; won: number } }; deviceKey: string; signature: string } };
  expect(body.body.rule).toMatchObject({ symbol: "005930", priceCapWon: 80000, basis: { kind: "amount", won: 100000 } });
  expect(body.body.signature.length).toBeGreaterThan(80);

  runs = [{ ruleId: "rule-abcdefgh", runDate: "20261109", atMs: Date.parse("2026-11-09T09:30:00+09:00"), reply: { type: "accepted", orderNo: "0000777", duplicate: false } }];
  await page.reload();
  await expect(main.getByRole("region", { name: "모으기 실행 기록" })).toContainText("주문 접수 0000777");
  listenerOnlyForbidden(scenario);
});

test("공개 모드 첫 로그인 뒤 마법사는 자동으로 열리지 않고 시스템 설정에서 열면 4단계 연결 테스트까지 이어진다", async ({ page, context, scenario }) => {
  const appOrigin = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
  scenario.publicMode.enable(SESSION);
  const gateway = await SyntheticGateway.install(context, appOrigin);
  await showGatewayMeta(context, `wss://${new URL(GATEWAY_ORIGIN).host}/v1/gateway`);
  await context.addInitScript(() => {
    sessionStorage.setItem("vv.login-started", "1");
  });

  await context.route(`${GATEWAY_ORIGIN}/v1/gateway-egress`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ips: ["203.0.113.24"], assignment: "register_all" }),
      headers: { "access-control-allow-origin": appOrigin, vary: "Origin" },
    }),
  );

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const dlg = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await expect(dlg).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBeNull();

  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await settings.getByRole("button", { name: "키 등록 마법사 열기" }).click();
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("list", { name: "설정 단계" }).getByRole("listitem")).toHaveCount(5);
  await dlg.getByRole("button", { name: /^키움증권/ }).click();
  await dlg.getByRole("button", { name: "다음" }).click();
  await expect(dlg).toContainText("203.0.113.24");
  await expect(dlg.getByRole("button", { name: "다음" })).toBeDisabled();

  await dlg.getByLabel("포털에 이 IP를 등록했습니다").check();
  await dlg.getByRole("button", { name: "다음" }).click();

  await expect(dlg).toContainText(`${VAULT_ORIGIN} (금고 iframe)`);
  const frame = page.frameLocator('iframe[title="증권사 키 금고"]');
  await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-PUBLIC-APPKEY-01");
  await frame.getByLabel("시크릿").fill("SYNTH-PUBLIC-SECRET-01");
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(dlg.getByRole("button", { name: "다음" })).toBeEnabled();
  await dlg.getByRole("button", { name: "다음" }).click();

  await expect(dlg.getByRole("button", { name: /이 브라우저에만 보관/ })).toHaveAttribute("aria-pressed", "true");
  await dlg.getByRole("button", { name: /기기 간 암호화 동기화/ }).click();
  await expect(dlg).toContainText("비밀번호를 잊으면 서버에서도 복구할 수 없으며");
  await expect(dlg.getByRole("button", { name: "다음" })).toBeDisabled();
  await dlg.getByRole("button", { name: /이 브라우저에만 보관/ }).click();
  await expect(dlg.getByRole("button", { name: "다음" })).toBeEnabled();
  await dlg.getByRole("button", { name: "다음" }).click();

  await dlg.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect(dlg).toContainText("게이트웨이가 토큰을 받아 금고에 돌려주었습니다");
  expect(gateway.received).toHaveLength(1);
  await dlg.getByRole("button", { name: "완료" }).click();
  await expect(dlg).toHaveCount(0);
  listenerOnlyForbidden(scenario);
});

test("공개 모드 매매 복기는 준비 중 안내를 보이고 주문 창 키 안내 카드에서 4단계 연결 테스트까지 마칠 수 있다", async ({ page, context, scenario }) => {
  const appOrigin = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
  scenario.publicMode.enable(SESSION);
  marketWindowsLayout(scenario);
  scenario.on((url) => url.pathname === "/api/symbols/005930/order-book", () => ({
    body: { symbol: "005930", asks: [{ price: 70_100, quantity: 10 }], bids: [{ price: 70_000, quantity: 20 }], totalAskQuantity: 10, totalBidQuantity: 20, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  }));
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({ body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } }));
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  const gateway = await SyntheticGateway.install(context, appOrigin);
  await showGatewayMeta(context, `wss://${new URL(GATEWAY_ORIGIN).host}/v1/gateway`);

  await context.route(`${GATEWAY_ORIGIN}/v1/gateway-egress`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ips: ["203.0.113.24"], assignment: "register_all" }),
      headers: { "access-control-allow-origin": appOrigin, vary: "Origin" },
    }),
  );

  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/journal");
  const journalNotice = page.getByTestId("journal-page").getByTestId("public-unavailable");
  await expect(journalNotice).toContainText("매매 복기는 준비 중입니다");
  await expect(page.getByTestId("journal-page").getByTestId("key-gate")).toHaveCount(0);

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const orderGate = page.getByTestId("key-gate");
  await expect(orderGate).toContainText("주문하려면 증권사 키를 연결하세요");
  await orderGate.getByRole("button", { name: "키 연결하기" }).click();

  const dlg = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("list", { name: "설정 단계" }).getByRole("listitem")).toHaveCount(5);
  await dlg.getByRole("button", { name: /^키움증권/ }).click();
  await dlg.getByRole("button", { name: "다음" }).click();
  await dlg.getByLabel("포털에 이 IP를 등록했습니다").check();
  await dlg.getByRole("button", { name: "다음" }).click();

  const frame = page.frameLocator('iframe[title="증권사 키 금고"]');
  await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-PUBLIC-APPKEY-02");
  await frame.getByLabel("시크릿").fill("SYNTH-PUBLIC-SECRET-02");
  await frame.getByRole("button", { name: "키 저장" }).click();
  await dlg.getByRole("button", { name: "다음" }).click();
  await dlg.getByRole("button", { name: "다음" }).click();

  await dlg.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect(dlg).toContainText("게이트웨이가 토큰을 받아 금고에 돌려주었습니다");
  expect(gateway.received).toHaveLength(1);
  await dlg.getByRole("button", { name: "완료" }).click();
  await expect(dlg).toHaveCount(0);
  listenerOnlyForbidden(scenario);
});

test("게이트웨이 일시 재연결 중에는 주문 창을 유지하고 매매 복기는 준비 중 안내를 보이며 no_keys에서만 키 안내 카드로 돌아간다", async ({ page, context, scenario }) => {
  const gateway = await FakeGateway.start();
  gateway.orderSwitch = false;
  try {
    scenario.publicMode.enable(SESSION);
    await showGatewayMeta(context, gateway.url);
    await gateway.routeApi(context);
    marketWindowsLayout(scenario);
    scenario.on((url) => url.pathname === "/api/symbols/005930/order-book", () => ({
      body: { symbol: "005930", asks: [{ price: 70_100, quantity: 10 }], bids: [{ price: 70_000, quantity: 20 }], totalAskQuantity: 10, totalBidQuantity: 20, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
    }));
    scenario.on((url) => url.pathname === "/api/symbols/005930/trades", () => ({ body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } }));
    scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("/");

    const orderWindow = page.getByTestId("order-window");
    await expect(orderWindow).toBeVisible();
    await expect(page.getByTestId("key-gate")).toHaveCount(0);
    await expect.poll(() => gateway.calls("accounts").length).toBeGreaterThan(0);
    await expect(orderWindow.getByTestId("order-gate")).toBeVisible();
    listenerOnlyForbidden(scenario);

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="order-window"]');
      const state = { node: target, sawKeyGate: false, unmounted: false };
      (window as unknown as { __orderReconnectProbe?: typeof state }).__orderReconnectProbe = state;
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-testid="key-gate"]')) state.sawKeyGate = true;
        if (state.node && !state.node.isConnected) state.unmounted = true;
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });

    const connectionsBefore = gateway.connections.length;
    gateway.dropConnections(1000);
    await expect.poll(() => gateway.connections.length).toBeGreaterThan(connectionsBefore);
    await expect.poll(() => gateway.live().length).toBe(1);
    await expect(orderWindow).toBeVisible();
    await expect(page.getByTestId("key-gate")).toHaveCount(0);
    const probe = await page.evaluate(() => {
      const state = (window as unknown as { __orderReconnectProbe?: { node: Element | null; sawKeyGate: boolean; unmounted: boolean } }).__orderReconnectProbe;
      return {
        sameNode: Boolean(state?.node && state.node === document.querySelector('[data-testid="order-window"]')),
        sawKeyGate: state?.sawKeyGate ?? true,
        unmounted: state?.unmounted ?? true,
      };
    });
    expect(probe).toEqual({ sameNode: true, sawKeyGate: false, unmounted: false });

    await page.getByRole("navigation", { name: "페이지 메뉴" }).getByRole("link", { name: "매매 복기", exact: true }).click();
    const journalNotice = page.getByTestId("journal-page").getByTestId("public-unavailable");
    await expect(journalNotice).toContainText("매매 복기는 준비 중입니다");
    await expect(page.getByTestId("journal-page").getByTestId("key-gate")).toHaveCount(0);

    await page.getByRole("navigation", { name: "페이지 메뉴" }).getByRole("link", { name: "작업 영역", exact: true }).click();
    await expect(orderWindow).toBeVisible();

    gateway.detachNoKeys();
    await expect(page.getByTestId("key-gate")).toHaveCount(1);
    await expect(page.getByTestId("order-window")).toHaveCount(0);
    listenerOnlyForbidden(scenario);
  } finally {
    await gateway.close();
  }
});

test("공개 모드 첫 진입은 삼성전자·연동 A·기본 지표 5개를 열고 시스템 설정 일반 탭에서 스타일·색상·밀도를 바꿀 수 있다", async ({ page, scenario }) => {
  scenario.documents.deleteLayout(DEFAULT_LAYOUT_ID);
  scenario.publicMode.enable(SESSION);
  serveRankings(scenario, { rows: () => rankingRows(10), pageSize: 10 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page)).toHaveAttribute("aria-label", /삼성전자/);
  await expect(cell(page).locator("[data-indicator-row]")).toHaveCount(5);
  for (const winId of ["cell-0", "watchlist", "screener"]) {
    await expect(windowHeaderById(page, winId).locator(".link-dot")).toHaveAccessibleName("연동 색: A");
  }

  await openSystemSettings(page);
  const dlg = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("tab", { name: /^일반/ })).toHaveAttribute("aria-selected", "true");

  const themeSection = dlg.getByRole("region", { name: "화면 스타일과 색상" });
  await themeSection.getByRole("radio", { name: "소프트 벤토" }).click();
  await themeSection.getByRole("radio", { name: "화이트" }).click();
  const densitySection = dlg.getByRole("region", { name: "목록 밀도" });
  await densitySection.getByRole("slider", { name: "목록 밀도" }).fill("1");

  await expect.poll(() =>
    page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      theme: document.documentElement.dataset.theme,
      density: document.documentElement.dataset.density,
    })),
  ).toEqual({ style: "bento", theme: "light", density: "micro" });

  await page.keyboard.press("Escape");
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() =>
    page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      theme: document.documentElement.dataset.theme,
      density: document.documentElement.dataset.density,
    })),
  ).toEqual({ style: "bento", theme: "light", density: "micro" });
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
  await page.goto("/");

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
  scenario.on("/api/backtest/verdict", () => ({ status: 409, body: { error: { code: "conflict", message: "새 실행이 들어와 멈췄습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.goto("/backtest");
  await expect(page.locator('[data-kpi="total"]')).not.toHaveAttribute("data-value", "");
  expect(runs.length).toBeGreaterThan(0);

  const drawer = page.getByRole("region", { name: "전략 서랍" });
  await page.getByRole("textbox", { name: "전략 코드" }).click();
  await page.keyboard.press("Control+s");
  await expect(drawer.getByRole("status")).toContainText("을 저장했습니다");
  await pollSaved(() => scenario.publicMode.documents.body("strategies", firstStrategyId(scenario))).toMatchObject({ revision: expect.any(Number), lastRun: expect.anything() });
  expect(documentWrites(scenario).filter((write) => write.includes("/api/strategies"))).toEqual([]);
  expect(documentWrites(scenario).some((write) => /^PUT \/v1\/documents\/strategies\/[\w-]+$/.test(write))).toBe(true);

  await drawer.getByRole("button", { name: "불러오기" }).click();
  const saved = page.getByRole("region", { name: "저장한 전략" });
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
