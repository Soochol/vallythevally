import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, test, type Scenario } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const RATE_LIMIT_MESSAGE = "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.";

function openWindowsLayout(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "watchlist", link: "a", kind: "watchlist" },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
    { id: "ranking", link: "a", kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } },
  ];
  const group = (id: string, tab: string) => ({ kind: "group" as const, id, tabs: [tab], active: tab });
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.3,
          first: group("g1", "cell-0"),
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.5,
            first: { kind: "split", dir: "row", ratio: 0.5, first: group("g2", "watchlist"), second: group("g3", "book") },
            second: { kind: "split", dir: "row", ratio: 0.5, first: group("g4", "trades"), second: group("g5", "ranking") },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });
}

test("공개 모드 첫 화면에서 /api·/v1 GET마다 첫 응답이 429여도 5초 안에 모든 창이 자료를 보이고 쓰기는 재시도하지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: ["005930", "000660"] }] });
  serveRankings(scenario, { rows: () => rankingRows(10), pageSize: 10 });
  scenario.reply((url) => url.pathname === "/api/quotes", {
    body: [
      { symbol: "005930", price: 70_000, change: 1_000, changeRate: 1.45, volume: 1_300_000, t: 1794186000, source: "polled", venue: "combined" },
      { symbol: "000660", price: 200_000, change: -2_000, changeRate: -0.99, volume: 500_000, t: 1794186000, source: "polled", venue: "combined" },
    ],
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: { symbol: "005930", asks: [{ price: 70_100, quantity: 10 }], bids: [{ price: 70_000, quantity: 20 }], totalAskQuantity: 10, totalBidQuantity: 20, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: { symbol: "005930", venue: "combined", trades: [{ time: "09:59:50", price: 70_000, quantity: 5, exchange: null }], skippedRows: 0 },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", {
    body: { symbol: "005930", upperLimit: null, lowerLimit: null },
  });
  openWindowsLayout(scenario);

  const startedAt = Date.now();
  const rejectedGets = new Set<string>();
  const getAttempts = new Map<string, number>();
  let windowReadsStartedAt: number | null = null;
  const serverNowMs = () => scenario.now + (Date.now() - startedAt);

  await page.route(/\/(?:api|v1)\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const key = `${url.pathname}${url.search}`;
    if (request.method() === "GET") {
      if (windowReadsStartedAt === null && url.pathname !== "/api/server-mode" && url.pathname !== "/v1/session" && !url.pathname.startsWith("/v1/documents/settings") && !url.pathname.startsWith("/v1/documents/watchlists") && !url.pathname.startsWith("/v1/documents/layouts")) {
        windowReadsStartedAt = Date.now();
      }
      getAttempts.set(key, (getAttempts.get(key) ?? 0) + 1);
      if (!rejectedGets.has(key)) {
        rejectedGets.add(key);
        const nowMs = serverNowMs();
        const retryAt = Math.floor(nowMs / 1000) + 1;
        const body = url.pathname.startsWith("/v1/")
          ? { code: "rate_limited", message: RATE_LIMIT_MESSAGE, retryAt }
          : { error: { code: "rate_limited", message: RATE_LIMIT_MESSAGE, reason: "rate_limited", retryAt, manualActionRequired: false } };
        await route.fulfill({
          status: 429,
          json: body,
          headers: { date: new Date(nowMs).toUTCString(), "retry-after": "1" },
        });
        return;
      }
    }
    await route.fallback();
  });

  await page.addInitScript(() => {
    Math.random = () => 0.01;
  });
  await page.setViewportSize({ width: 1600, height: 900 });
  const navStart = Date.now();
  await page.goto("/chart");

  await expect(page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="005930"]')).toContainText("70,000");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("book-window")).toContainText("70,000");
  await expect(page.getByTestId("trade-row")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "순위 창" })).toContainText("받은 시각");
  await expect(page.getByText("요청이 너무 잦습니다")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);

  const readyAt = Date.now();
  expect(windowReadsStartedAt).not.toBeNull();
  expect(readyAt - windowReadsStartedAt!).toBeLessThan(5_000);
  expect(readyAt - navStart).toBeLessThan(10_000);
  for (const prefix of ["/api/server-mode", "/v1/session", "/v1/documents/settings/main", "/v1/documents/watchlists/main", "/v1/documents/drawings/005930", "/api/bars", "/api/quotes", "/api/symbols/005930/order-book", "/api/symbols/005930/trades"]) {
    const matched = [...getAttempts.entries()].filter(([key]) => key.startsWith(prefix));
    expect(matched.length).toBeGreaterThan(0);
    expect(matched.some(([, count]) => count >= 2)).toBe(true);
  }

  const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;
  const watchlistPuts = () => scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r) === "/v1/documents/watchlists/main").length;
  await pollSaved(watchlistPuts).toBe(1);

  const watchlistRow = page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="000660"] [data-main]');
  await watchlistRow.press("Alt+ArrowUp");
  await pollSaved(watchlistPuts).toBe(2);
  expect(scenario.requests.filter((r) => r.method() === "DELETE")).toHaveLength(0);
  expect(scenario.requests.filter((r) => r.method() !== "GET" && (pathOf(r).startsWith("/api/trading/") || pathOf(r).startsWith("/v1/orders")))).toHaveLength(0);
});
