import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { THEME_KEYS } from "../src/persist/theme";
import { serveMarketRankings } from "./fixtures/market-data";
import { DEFAULT_LAYOUT_ID, activateWindowById, canvasWindow, cell, expect, test, type Scenario } from "./harness";
import { PHONE } from "./phone";

const DENSITIES = ["compact", "spacious"] as const;

const SYMBOLS = ["005930", "000660", "035420", "005380", "051910", "068270"];

async function useTheme(page: Page, themeKey: string): Promise<void> {
  await page.addInitScript((theme) => localStorage.setItem("vally.theme", theme), themeKey);
}

async function openAt(page: Page, density: string, url: string): Promise<void> {
  await page.goto(url);
  await page.evaluate((rowDensity) => localStorage.setItem("vally.density", rowDensity), density);
  await page.reload();
}

function seedWatchlist(scenario: Scenario): void {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: SYMBOLS, groups: [] } : list)),
  });
}

function addWindows(scenario: Scenario, extra: LayoutWindow[]): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows: [...layout.windows, ...extra], placement: {}, revision: layout.revision + 1 });
}

function serveTape(scenario: Scenario): void {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: null, lowerLimit: null } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: { symbol: "005930", venue: "combined", trades: [{ time: "10:00:01", price: 70_000, quantity: 10, exchange: "krx" }, { time: "10:00:02", price: 70_100, quantity: 25, exchange: "krx" }], skippedRows: 0 },
  });
}

function serveOrderBook(scenario: Scenario): void {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: {
      symbol: "005930",
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + i * 100, quantity: 1_000 + i * 120 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - i * 100, quantity: 1_400 - i * 90 })),
      totalAskQuantity: 14_000,
      totalBidQuantity: 16_000,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
}

const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: false });

for (const themeKey of THEME_KEYS) {
  test(`촬영: ${themeKey} 작업 영역`, async ({ page, scenario }) => {
    await useTheme(page, themeKey);
    seedWatchlist(scenario);
    serveTape(scenario);
    addWindows(scenario, []);
    for (const density of DENSITIES) {
      await openAt(page, density, "/?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await shot(page, `${themeKey}-${density}-workspace`);
    }
  });

  test(`촬영: ${themeKey} 차트와 호가`, async ({ page, scenario }) => {
    await useTheme(page, themeKey);
    serveOrderBook(scenario);
    serveTape(scenario);
    addWindows(scenario, [{ id: "book", link: null, kind: "book" }, { id: "trades", link: null, kind: "trades" }]);
    for (const density of DENSITIES) {
      await openAt(page, density, "/?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await activateWindowById(page, "book");
      await expect(page.getByTestId("book-window")).toBeVisible();
      await shot(page, `${themeKey}-${density}-chart-book`);
    }
  });

  test(`촬영: ${themeKey} 관심종목`, async ({ page, scenario }) => {
    await useTheme(page, themeKey);
    seedWatchlist(scenario);
    serveTape(scenario);
    addWindows(scenario, []);
    for (const density of DENSITIES) {
      await openAt(page, density, "/?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      const frame = canvasWindow(page, "watchlist");
      await expect(frame).toContainText("삼성전자");
      await frame.screenshot({ path: test.info().outputPath(`${themeKey}-${density}-watchlist.png`) });
    }
  });

  test(`촬영: ${themeKey} 시장 종합`, async ({ page, scenario }) => {
    await useTheme(page, themeKey);
    serveMarketRankings(scenario);
    for (const density of DENSITIES) {
      await openAt(page, density, "/market");
      await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
      await shot(page, `${themeKey}-${density}-market`);
    }
  });
}

test.describe("휴대폰", () => {
  test.use(PHONE);

  for (const themeKey of THEME_KEYS) {
    test(`촬영: ${themeKey} 휴대폰 차트와 관심종목`, async ({ page, scenario }) => {
    await useTheme(page, themeKey);
      seedWatchlist(scenario);
      for (const density of DENSITIES) {
        await openAt(page, density, "/?symbol=005930");
        await expect(cell(page)).toHaveAttribute("aria-busy", "false");
        await shot(page, `${themeKey}-${density}-phone-chart`);
        await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "관심종목" }).click();
        await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
        await shot(page, `${themeKey}-${density}-phone-watchlist`);
      }
    });
  }
});
