import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { Period } from "../src/api/generated/Period";
import { formatChange, formatPercent, formatPrice } from "../src/lib/format";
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

const PAST_DATE = "2026-11-05";

async function openPastDate(page: Page) {
  const calendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
  await expect(calendar).toBeVisible();
  const received = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/bars/jump");
  await calendar.locator(`[data-date="${PAST_DATE}"]`).click();
  const { bars } = (await (await received).json()) as { bars: Bar[] };
  await expect(page.locator("[data-jump-chip]")).toContainText(PAST_DATE);
  await page.mouse.move(0, 0);
  const [previous, last] = bars.slice(-2);
  const change = last!.c - previous!.c;
  return { price: formatPrice(last!.c, false), change: formatChange(change, false), rate: formatPercent((change / previous!.c) * 100) };
}

test.describe("과거 보기의 등락률 기준", () => {
  test.use({ clockStart: "20261109100000" });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-09T10:00:00+09:00"));
  });

  test("PC 분봉 차트 머리는 앞 봉 종가로 재고 돌아오면 시세의 전일 종가로 잰다", async ({ page, scenario }) => {
    const shown = serveQuote(scenario, STOCK, 3_700);
    openChartOf(scenario, STOCK);
    await openChart(page);
    await pickChartPeriod(page, "5분");
    await page.mouse.move(0, 0);
    await expectBarsShown(page);
    const head = chartPriceRow(page).locator("[data-legend-change]");
    await expect(head).toHaveText(`${shown.change}  ${shown.rate}`);
    await page.locator("[data-jump-cal-trigger]").first().click();
    const past = await openPastDate(page);
    await expect(head).toHaveText(`${past.change}  ${past.rate}`);
    await page.locator("[data-jump-live]").click();
    await page.mouse.move(0, 0);
    await expect(head).toHaveText(`${shown.change}  ${shown.rate}`);
  });

  test.describe("휴대폰", () => {
    test.use(PHONE);

    test("분봉 종목 머리는 앞 봉 종가로 재고 돌아오면 시세의 전일 종가로 잰다", async ({ page, scenario }) => {
      const shown = serveQuote(scenario, STOCK, 3_700);
      await page.goto(`/?screen=stock&code=${STOCK}`);
      await expectBarsShown(page);
      await page.getByTestId("phone-chart-toolbar").locator("[data-period-chip='minute']").click();
      await expect(cell(page)).toHaveAttribute("aria-label", /5분$/);
      await expectBarsShown(page);
      const price = page.getByTestId("phone-stock-price");
      const head = page.getByTestId("phone-stock-change");
      await expect(head).toContainText(shown.rate);

      await page.getByTestId("phone-chart-more-periods").click();
      await page.getByRole("menuitem", { name: "과거 날짜 선택", exact: true }).click();
      const past = await openPastDate(page);
      await expect(price).toHaveText(past.price);
      await expect(head).toContainText(past.change);
      await expect(head).toContainText(past.rate);

      await page.locator("[data-jump-live]").click();
      await page.mouse.move(0, 0);
      await expect(price).toHaveText(formatPrice(shown.price, false));
      await expect(head).toContainText(shown.change);
      await expect(head).toContainText(shown.rate);
    });

    test("주봉은 과거로 옮겨도 머리가 현재가이고 시세의 전일 종가로 잰다", async ({ page, scenario }) => {
      const shown = serveQuote(scenario, STOCK, 3_700);
      await page.goto(`/?screen=stock&code=${STOCK}`);
      await expectBarsShown(page);
      await page.getByTestId("phone-chart-toolbar").locator("[data-period-chip='W']").click();
      await expect(cell(page)).toHaveAttribute("aria-label", /주$/);
      await expectBarsShown(page);
      await cell(page).focus();
      await page.keyboard.press("Alt+ArrowLeft");
      await expect(page.getByTestId("phone-stock-price")).toHaveText(formatPrice(shown.price, false));
      const head = page.getByTestId("phone-stock-change");
      await expect(head).toContainText(shown.change);
      await expect(head).toContainText(shown.rate);
    });
  });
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
