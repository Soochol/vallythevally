import type { Page } from "@playwright/test";
import type { Period } from "../src/api/generated/Period";
import { formatChange, formatPercent } from "../src/lib/format";
import { chartPriceRow } from "./chart-head";
import { CommunityFixture } from "./fixtures/community";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { hubTrade } from "./fixtures/krx-only-opening";
import { cell, chartOf, expect, openChart, pickChartPeriod, type Scenario, test as base } from "./harness";
import { PHONE } from "./phone";

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

const STOCK = "005930";
const INDEX = "IDX:001";
const PHONE_PERIODS = ["minute", "W", "D"] as const;

const lastCloseOf = (scenario: Scenario, symbol: string): number => {
  const { bars, current } = scenario.market.page({ symbol });
  return (current ?? bars.at(-1)!).c;
};

function serveBarsClosingAt(scenario: Scenario, symbol: string, price: number) {
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === symbol, (request) => {
    const period = new URL(request.url()).searchParams.get("period") as Period;
    const page = scenario.market.page({ symbol, period });
    const last = page.current ?? page.bars.at(-1)!;
    const closing = { ...last, c: price, h: Math.max(last.h, price), l: Math.min(last.l, price) };
    return { body: page.current === null ? { ...page, bars: [...page.bars.slice(0, -1), closing] } : { ...page, current: closing } };
  });
}

function serveQuote(scenario: Scenario, symbol: string, change: number) {
  const price = lastCloseOf(scenario, symbol);
  const quote = { ...scenario.market.quote(symbol)!, price, change, changeRate: (change / (price - change)) * 100 };
  serveBarsClosingAt(scenario, symbol, price);
  scenario.on((url) => url.pathname === "/api/quotes", (request) => ({
    body: (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").flatMap((code) => (code === symbol ? [quote] : (scenario.market.quote(code) ?? []))),
  }));
  scenario.reply((url) => url.pathname === `/api/symbols/${symbol}/day-summary`, {
    body: { symbol, venue: "combined", price, previousClose: price - change, open: price, high: price, low: price, volume: 1_000, tradeValueWon: 1_000 * price, t: quote.t },
  });
  return { price, change: formatChange(change, symbol === INDEX), rate: formatPercent(quote.changeRate) };
}

function openChartOf(scenario: Scenario, symbol: string) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((window) => (window.kind === "chart" ? { ...window, symbol } : window)),
  });
}

async function expectBarsShown(page: Page) {
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
}

test.describe("휴대폰 종목 머리", () => {
  test.use(PHONE);

  for (const { name, symbol, change } of [
    { name: "종목", symbol: STOCK, change: 3_700 },
    { name: "지수", symbol: INDEX, change: 37.25 },
  ]) {
    test(`${name}의 등락은 주기를 바꿔도 시세 조회 응답의 전일대비·등락률과 같다`, async ({ page, scenario }) => {
      const shown = serveQuote(scenario, symbol, change);
      await page.goto(`/?screen=stock&code=${symbol}`);
      await expectBarsShown(page);
      const head = page.getByTestId("phone-stock-change");
      await expect(head).toContainText(shown.change);
      await expect(head).toContainText(shown.rate);
      for (const period of PHONE_PERIODS) {
        const chip = page.getByTestId("phone-chart-toolbar").locator(`[data-period-chip='${period}']`);
        await chip.click();
        await expect(chip).toHaveAttribute("aria-pressed", "true");
        await expectBarsShown(page);
        await expect(head).toContainText(shown.change);
        await expect(head).toContainText(shown.rate);
      }
    });
  }
});

async function expectDesktopHead(page: Page, text: string) {
  const head = chartPriceRow(page).locator("[data-legend-change]");
  await expect(head).toHaveText(text);
  for (const period of ["주", "일"]) {
    await pickChartPeriod(page, period);
    await expectBarsShown(page);
    await expect(head).toHaveText(text);
  }
}

for (const { name, symbol, change } of [
  { name: "종목", symbol: STOCK, change: 3_700 },
  { name: "지수", symbol: INDEX, change: 37.25 },
]) {
  test(`PC 차트 머리의 ${name} 등락은 주기를 바꿔도 시세 조회 응답과 같다`, async ({ page, scenario }) => {
    const shown = serveQuote(scenario, symbol, change);
    openChartOf(scenario, symbol);
    await openChart(page);
    await expectBarsShown(page);
    await expectDesktopHead(page, `${shown.change}  ${shown.rate}`);
  });
}

test("PC 차트 머리의 등락은 실시간 체결의 전일 종가를 따른다", async ({ page, scenario, hub }) => {
  new CommunityFixture(scenario, { posts: [], chatMessages: [] });
  const shown = serveQuote(scenario, STOCK, 3_700);
  openChartOf(scenario, STOCK);
  await openChart(page);
  await expectBarsShown(page);
  hubTrade(hub, STOCK, { atMs: scenario.now, price: shown.price, previousClose: shown.price - 5_000 });
  await expectDesktopHead(page, `+5,000  ${formatPercent((5_000 / (shown.price - 5_000)) * 100)}`);
});
