import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { densityFromStep, densityStep, type Density } from "../src/persist/density";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, windowTabs } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const CODES = Array.from({ length: 20 }, (_, i) => String(950_000 + i * 10));
const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const root = (page: Page) => page.locator("html");
const densitySlider = (page: Page) => dialog(page).getByRole("slider", { name: "목록 밀도", exact: true });

async function setDensity(page: Page, target: Density) {
  await densitySlider(page).fill(String(densityStep(target)));
}

function seed(scenario: Scenario) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: CODES }] });
}

function seedWithBookAndTrades(scenario: Scenario) {
  seed(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "trades", link: null, kind: "trades" },
    { id: "book", link: null, kind: "book" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", {
    body: { symbol: "005930", upperLimit: 91_000, lowerLimit: 49_000 },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: {
      symbol: "005930",
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + i * 100, quantity: 1_000 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - i * 100, quantity: 1_000 })),
      totalAskQuantity: 10_000,
      totalBidQuantity: 10_000,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", {
    body: {
      symbol: "005930",
      venue: "combined",
      trades: [{ time: "10:00:01", price: 70_000, quantity: 10, exchange: "krx" }],
      skippedRows: 0,
    },
  });
}

async function open(page: Page) {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  await dialog(page).getByRole("tab", { name: /^일반/ }).click();
}

const shownDensity = async (page: Page) => densityFromStep(Number(await densitySlider(page).inputValue()));

test.describe("밀도 표시는 실제 줄 높이를 따른다", () => {
  test("밀도를 저장하지 못하는 브라우저에서 보통을 고르고 설정을 다시 열면 보통이 골라져 있다", async ({ scenario, page }) => {
    seed(scenario);
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem;
      const set = Storage.prototype.setItem;
      Storage.prototype.getItem = function (this: Storage, key: string) {
        if (key === "vally.density") throw new DOMException("blocked", "SecurityError");
        return get.call(this, key);
      };
      Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
        if (key === "vally.density") throw new DOMException("blocked", "SecurityError");
        return set.call(this, key, value);
      };
    });
    await open(page);
    await openSettings(page);
    await setDensity(page, "normal");
    await expect(root(page)).toHaveAttribute("data-density", "normal");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await openSettings(page);
    await expect(densitySlider(page)).toHaveValue("4");
    await expect(root(page)).toHaveAttribute("data-density", "normal");
  });

  test("다른 탭에서 밀도를 바꾸면 이 탭의 설정·체결 창·목록 밀도를 따르는 호가창이 함께 바뀐다", async ({ scenario, page }) => {
    seedWithBookAndTrades(scenario);
    await open(page);
    await expect(root(page)).toHaveAttribute("data-density", "compact");
    await windowTabs(page).getByRole("tab", { name: /^10호가/ }).click();
    await expect(page.getByTestId("book-window")).toHaveAttribute("data-ladder-density", "compact");

    const other = await page.context().newPage();
    await open(other);
    await openSettings(other);
    await setDensity(other, "max");
    await expect(root(other)).toHaveAttribute("data-density", "max");

    await page.bringToFront();
    await expect(root(page)).toHaveAttribute("data-density", "max");
    await expect(page.getByTestId("book-window")).toHaveAttribute("data-ladder-density", "max");
    await expect.poll(() => page.getByTestId("book-window").locator(".mw-lr").first().evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(34);

    await windowTabs(page).getByRole("tab", { name: /^체결/ }).click();
    await expect(page.getByTestId("trade-row").first()).toBeVisible();
    await expect.poll(() => page.getByTestId("trade-row").first().evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(32);

    await openSettings(page);
    await expect.poll(async () => (await shownDensity(page)) === (await root(page).getAttribute("data-density"))).toBe(true);
  });
});
