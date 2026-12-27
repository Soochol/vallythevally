import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, test, pollSaved } from "./harness";

test.use({ clockStart: "20261109100000" });
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const quote = (price = 50_000, change = -1000, changeRate = -1.96): Quote => ({ symbol: "005930", price, change, changeRate, volume: 1_300_000, t: 1794186000, source: "realtime", venue: "combined" });

function putWatchlist(scenario: Scenario, symbols: string[]) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => i === 0 ? { ...list, symbols } : list), revision: current.revision + 1 });
  scenario.reply("/api/quotes", { body: [quote()] });
}
const timesAsked = (urls: readonly string[], code: string) => urls.filter((url) => new URL(url).searchParams.get("symbols")!.split(",").includes(code)).length;

function recordQuoteRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/quotes")) urls.push(request.url()); });
  return urls;
}

test("실시간 시세와 봉 응답은 관심종목 줄과 차트를 바꾸고 REST를 반복하지 않는다", async ({ page, scenario }) => {
  putWatchlist(scenario, ["005930"]);
  const requests = recordQuoteRequests(page);
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const chart = chartOf(cell(page));
  const button = row(page, "005930").locator("[data-main]");
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  await pollSaved(() => scenario.live.subscriptions().some(value => value.symbol === "005930")).toBe(true);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(51_500, 500, 0.98)] });
  scenario.live.update("005930", { c: 51_500 });
  await expect(chart).toHaveAttribute("data-last-close", "51500");
  await expect(button).toHaveAccessibleName("삼성전자 51,500 +500 +0.98%");
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(49_800, -1200, -2.35)] });
  scenario.live.update("005930", { c: 49_800 });
  await expect(chart).toHaveAttribute("data-last-close", "49800");
  await expect(button).toHaveAccessibleName("삼성전자 49,800 −1,200 −2.35%");
  expect(timesAsked(requests, "005930")).toBe(1);
});

test("제한된 관심종목도 배지 없이 마지막 값을 두고 제한 해제 뒤 추가 조회를 하지 않는다", async ({ page, scenario }) => {
  const synthetic = Array.from({ length: 199 }, (_, i) => String(950_000 + i * 10));
  putWatchlist(scenario, [synthetic[0]!, "005930", ...synthetic.slice(1)]);
  for (const code of synthetic) scenario.reply(`/api/symbols/${code}`, { body: { code, name: `합성${code}`, kind: "common", market: "kospi", nxtEnabled: false } });
  const requests = recordQuoteRequests(page);
  await page.goto("/chart");
  await expect(page.getByText("200종목", { exact: true })).toBeVisible();
  const button = row(page, "005930").locator("[data-main]");
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  scenario.live.emit({ type: "watch_limited", symbols: ["005930"] });
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...quote(), symbol: synthetic[1]!, price: 12_340 }] });
  await expect(row(page, synthetic[1]!)).toContainText("12,340");
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  await row(page, synthetic[0]!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "관심종목에서 빼기" }).click();
  scenario.live.emit({ type: "watch_limited", symbols: [] });
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  expect(requests.filter((url) => url.includes("005930"))).toHaveLength(1);
});


test("여러 그룹의 같은 종목은 한 번만 구독하고 모든 행에 같은 시세를 보인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: current.revision + 1, lists: [{ id: "overlap", name: "공유", symbols: ["005930"], groups: [
    { id: "A", name: "첫째", symbols: ["005930"] }, { id: "B", name: "둘째", symbols: ["005930"] },
  ] }] });
  scenario.reply("/api/quotes", { body: [quote()] });
  const requests = recordQuoteRequests(page);
  await page.goto("/chart?symbol=005930");
  const buttons = row(page, "005930").locator("[data-main]");
  await expect(buttons).toHaveCount(2);
  await expect(buttons.first()).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  await pollSaved(() => scenario.live.messages.filter((frame) => frame.type === "watch").map((frame) => frame.symbols.filter((s) => !s.startsWith("IDX:"))).filter((stocks) => stocks.length > 0)).toEqual([["005930"]]);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(51_500, 500, 0.98)] });
  await expect(buttons.first()).toHaveAccessibleName("삼성전자 51,500 +500 +0.98%");
  await expect(buttons.last()).toHaveAccessibleName("삼성전자 51,500 +500 +0.98%");
  expect(timesAsked(requests, "005930")).toBe(1);
});

test("예상 시세 줄은 가격 뒤에 별표를 단다", async ({ page, scenario }) => {
  putWatchlist(scenario, ["005930"]);
  await page.goto("/chart?symbol=005930");
  const button = row(page, "005930").locator("[data-main]");
  const price = row(page, "005930").locator('[data-cell="price"]');
  await expect(button).toHaveAccessibleName("삼성전자 50,000 −1,000 −1.96%");
  await pollSaved(() => scenario.live.subscriptions().some(value => value.symbol === "005930")).toBe(true);
  const heightBefore = (await row(page, "005930").boundingBox())?.height;
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...quote(194_900, 17_400, 9.8), source: "expected" }] });
  await expect(price).toHaveText("194,900*");
  await expect(button).toHaveAccessibleName("삼성전자 194,900 +17,400 +9.80% 예상체결");
  await expect(price.getByText("*")).toHaveAttribute("title", "예상체결가");
  expect((await row(page, "005930").boundingBox())?.height).toBe(heightBefore);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(195_000, 17_500, 9.86)] });
  await expect(price).toHaveText("195,000");
  await expect(button).toHaveAccessibleName("삼성전자 195,000 +17,500 +9.86%");
});

test("동시호가 예상 시세(거래량 0)가 REST보다 먼저 와도 뒤늦게 온 REST 누적 거래대금을 백필하고 유지한다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => (i === 0 ? { ...list, symbols: ["005930"] } : list)), revision: current.revision + 1 });
  const quotesHold = scenario.hold("/api/quotes");

  await page.goto("/chart?symbol=005930");
  await quotesHold.received;
  await pollSaved(() => scenario.live.messages.some((frame) => frame.type === "watch" && frame.symbols.includes("005930"))).toBe(true);

  const price = row(page, "005930").locator('[data-cell="price"]');
  const tradedValue = row(page, "005930").locator('[data-cell="tradedValue"]');
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...quote(70_500, 500, 0.71), volume: 0, source: "expected" }] });
  await expect(price).toHaveText("70,500*");
  await expect(tradedValue).toHaveText("—");

  quotesHold.reply({ body: [{ ...quote(70_000, 0, 0), volume: 1_500_000, source: "polled", tradedMillionWon: 105_000 }] });
  await expect(price).toHaveText("70,500*");
  await expect(tradedValue).toHaveText("1,050억");

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...quote(70_800, 800, 1.14), volume: 0, source: "expected" }] });
  await expect(price).toHaveText("70,800*");
  await expect(tradedValue).toHaveText("1,050억");
});

test("스크롤로 새로 들어온 줄의 첫 조회가 실패해도 새로고침 없이 스스로 채워진다", async ({ page, scenario }, info) => {
  const many = Array.from({ length: 120 }, (_, i) => String(940_000 + i));
  const last = many[many.length - 1]!;
  const priceOf = (code: string) => 10_000 + Number(code.slice(-3)) * 10;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const watchWin = layout.windows.find((w) => w.kind === "watchlist")!;
  const chartWin = layout.windows.find((w) => w.kind === "chart")!;
  scenario.documents.saveLayout({
    ...layout,
    windows: [chartWin, watchWin],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [chartWin.id]: { x: 0, y: 0, w: 0.62, h: 1 },
          [watchWin.id]: { x: 0.64, y: 0, w: 0.36, h: 1 },
        },
        order: [chartWin.id, watchWin.id],
      },
    },
    revision: layout.revision + 1,
  });
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    lists: current.lists.map((list, i) => (i === 0 ? { ...list, symbols: many } : list)),
    revision: current.revision + 1,
  });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", watchColumns: ["price", "changeRate", "tradedValue"], revision: ui.revision + 1 });
  scenario.on((url) => /^\/api\/symbols\/\d{6}$/.test(url.pathname), (request) => {
    const code = new URL(request.url()).pathname.split("/").pop()!;
    return { body: { code, name: `종목${code}`, kind: "common", market: "kospi", nxtEnabled: false } };
  });

  let sawPrimeTail = false;
  let failedTailLease = false;
  let recoveredTailLease = false;
  scenario.on((url) => url.pathname === "/api/quotes", (request) => {
    const codes = new URL(request.url()).searchParams.get("symbols")!.split(",");
    if (codes.includes(last)) {
      if (!sawPrimeTail) {
        sawPrimeTail = true;
        return { body: [] };
      }
      if (!failedTailLease) {
        failedTailLease = true;
        return {
          status: 500,
          body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      recoveredTailLease = true;
    }
    return {
      body: codes.map((code) => ({
        symbol: code,
        price: priceOf(code),
        change: 250,
        changeRate: 2.5,
        volume: 100_000,
        tradedMillionWon: 1_500,
        t: 1794186000,
        source: "polled" as const,
        venue: "combined" as const,
      })),
    };
  });

  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, many[0]!).locator('[data-cell="price"]')).toHaveText(priceOf(many[0]!).toLocaleString("ko-KR"));
  await expect(row(page, many[0]!).locator('[data-cell="tradedValue"]')).toHaveText("15.0억");
  await pollSaved(() => sawPrimeTail).toBe(true);

  await panel(page).locator(".overflow-y-auto").evaluate((scroller) => { scroller.scrollTop = scroller.scrollHeight; });
  await expect(row(page, last)).toBeVisible();
  await pollSaved(() => failedTailLease).toBe(true);
  await expect(row(page, last).locator('[data-cell="price"]')).toHaveText("—");
  await expect(row(page, last).locator('[data-cell="changeRate"]')).toHaveText("—");
  await expect(row(page, last).locator('[data-cell="tradedValue"]')).toHaveText("—");
  await info.attach("watchlist-empty-before-recovery", { body: await panel(page).screenshot(), contentType: "image/png" });

  await expect(row(page, last).locator('[data-cell="price"]')).toHaveText(priceOf(last).toLocaleString("ko-KR"));
  await expect(row(page, last).locator('[data-cell="changeRate"]')).toContainText("+2.50%");
  await expect(row(page, last).locator('[data-cell="tradedValue"]')).toHaveText("15.0억");
  expect(recoveredTailLease).toBe(true);
  await info.attach("watchlist-recovered", { body: await panel(page).screenshot(), contentType: "image/png" });
});
