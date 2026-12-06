import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { DENSITY_STORAGE_KEY, densityStep, type Density } from "../src/persist/density";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test, withFirstChart } from "./harness";
import { FUNDAMENTAL_FIGURES, pinQuote } from "./order-window";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneMoreItem, PHONE } from "./phone";
import { accountMenuButton, openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const ALL_TIERS: readonly Density[] = ["micro", "ultra", "compact", "normal", "spacious", "relaxed", "max"];
const CAPPED_TIERS: readonly Density[] = ["spacious", "relaxed", "max"];
const CODES = ["005930", "000660", "035420"];

const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const accountMenu = (page: Page) => page.getByRole("menu", { name: "계정 메뉴" });
const rightPanel = (page: Page) => page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
const bookSettingsPop = (page: Page) => page.getByTestId("book-settings");
const chromeFrames = (page: Page): Locator[] => [
  page.locator(".desktop-topbar"),
  page.locator("[data-window-header]").first(),
  page.locator("footer.status-bar"),
];

function bookSnapshot(base: number): OrderBook {
  return {
    symbol: "005930",
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 20 + i })),
    totalAskQuantity: 1000,
    totalBidQuantity: 3000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function seedWorkspace(scenario: Scenario) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: CODES }] });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: bookSnapshot(70000) });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, "005930", 70000, 1000);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    indicators: [
      { id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
    compare: [],
    panels: [],
  };
  const updated = withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings });
  const windows: LayoutWindow[] = updated.some((w) => w.kind === "book")
    ? updated
    : [...updated, { id: "book", link: null, kind: "book" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

async function openDesktop(page: Page) {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").first()).toBeVisible();
}

async function applyDensityAttr(page: Page, density: Density) {
  await page.evaluate((value) => {
    document.documentElement.dataset.density = value;
  }, density);
}

async function boxMetrics(locator: Locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      fontSize: parseFloat(getComputedStyle(el).fontSize),
    };
  });
}

async function checkFitsViewport(locator: Locator, width: number, height: number) {
  const result = await locator.evaluate(
    (el, bounds) => {
      const rect = el.getBoundingClientRect();
      return {
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        bottom: Math.round(rect.bottom),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        maxWidth: bounds.width,
        maxHeight: bounds.height,
      };
    },
    { width, height },
  );
  expect(result.top).toBeGreaterThanOrEqual(0);
  expect(result.left).toBeGreaterThanOrEqual(0);
  expect(result.right).toBeLessThanOrEqual(result.maxWidth);
  expect(result.bottom).toBeLessThanOrEqual(result.maxHeight);
  expect(result.scrollWidth).toBeLessThanOrEqual(result.clientWidth);
}

async function checkMicroFloors(container: Locator) {
  const violations = await container.evaluate((root) => {
    const issues: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>("button, [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], input[type=text], input[type=number]")) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (Math.round(rect.height) < 24) {
        issues.push(`target ${el.tagName.toLowerCase()}.${el.className} h=${Math.round(rect.height)}px`);
      }
    }
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      const ownText = [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "");
      if (!ownText) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 11) {
        issues.push(`font ${el.tagName.toLowerCase()} ${size}px "${el.textContent!.trim().slice(0, 20)}"`);
      }
    }
    return issues;
  });
  expect(violations).toEqual([]);
}

test("계정 메뉴·시스템 설정·우클릭 메뉴가 4묶음 조작 밀도와 상한 일치를 따르고 compact 기본 픽셀을 유지한다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await accountMenuButton(page).click();
  await expect(accountMenu(page)).toBeVisible();
  const acctByDensity: Record<string, { height: number; fontSize: number }> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    const item = accountMenu(page).locator(".acct-item").first();
    const m = await boxMetrics(item);
    acctByDensity[density] = { height: m.height, fontSize: m.fontSize };
  }
  expect(acctByDensity.micro).toEqual({ height: 28, fontSize: 11 });
  expect(acctByDensity.ultra).toEqual({ height: 32, fontSize: 12 });
  expect(acctByDensity.compact).toEqual({ height: 36, fontSize: 13 });
  expect(acctByDensity.normal).toEqual({ height: 40, fontSize: 14 });
  for (const capped of CAPPED_TIERS) {
    expect(acctByDensity[capped], capped).toEqual(acctByDensity.normal);
  }
  await page.keyboard.press("Escape");

  await applyDensityAttr(page, "compact");
  await openSystemSettings(page);
  await settingsDialog(page).getByRole("tab", { name: /^일반/ }).click();
  const slider = settingsDialog(page).getByRole("slider", { name: "목록 밀도", exact: true });
  const navTab = settingsDialog(page).locator('nav [role="tab"]').first();
  const tabByDensity: Record<string, { height: number; fontSize: number }> = {};
  for (const density of ALL_TIERS) {
    await slider.fill(String(densityStep(density)));
    const m = await boxMetrics(navTab);
    tabByDensity[density] = { height: m.height, fontSize: m.fontSize };
  }
  expect(tabByDensity.micro).toEqual({ height: 28, fontSize: 11 });
  expect(tabByDensity.ultra).toEqual({ height: 32, fontSize: 12 });
  expect(tabByDensity.compact).toEqual({ height: 36, fontSize: 13 });
  expect(tabByDensity.normal).toEqual({ height: 40, fontSize: 14 });
  for (const capped of CAPPED_TIERS) {
    expect(tabByDensity[capped], capped).toEqual(tabByDensity.normal);
  }
  await page.keyboard.press("Escape");

  await applyDensityAttr(page, "compact");
  await page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").first().click({ button: "right" });
  const ctxMenu = page.locator('[role="menu"].ui-menu').first();
  await expect(ctxMenu).toBeVisible();
  const menuByDensity: Record<string, { height: number; fontSize: number }> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    const m = await boxMetrics(ctxMenu.locator("[data-menu-item]").first());
    menuByDensity[density] = { height: m.height, fontSize: m.fontSize };
  }
  expect(menuByDensity.micro).toEqual({ height: 24, fontSize: 11 });
  expect(menuByDensity.ultra).toEqual({ height: 28, fontSize: 12 });
  expect(menuByDensity.compact).toEqual({ height: 32, fontSize: 13 });
  expect(menuByDensity.normal).toEqual({ height: 38, fontSize: 14 });
  for (const capped of CAPPED_TIERS) {
    expect(menuByDensity[capped], capped).toEqual(menuByDensity.normal);
  }
});

test("차트 설정·지표 상세·호가 설정 팝오버가 4묶음 조작 밀도와 normal 이상 260px 폭을 따른다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  await expect(rightPanel(page)).toBeVisible();

  await cell(page).locator('[data-indicator-row="m20"] [data-indicator-token]').click();
  const detailHead = rightPanel(page).locator(".crp-detail-head");
  await expect(detailHead).toBeVisible();
  const detailByDensity: Record<string, number> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    detailByDensity[density] = (await boxMetrics(detailHead)).height;
  }
  expect(detailByDensity.micro).toBe(28);
  expect(detailByDensity.ultra).toBe(32);
  expect(detailByDensity.compact).toBe(36);
  expect(detailByDensity.normal).toBe(40);
  for (const capped of CAPPED_TIERS) {
    expect(detailByDensity[capped], capped).toBe(40);
  }
  await page.keyboard.press("Escape");

  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  const csRow = rightPanel(page).locator(".cs-row").first();
  await expect(csRow).toBeVisible();
  const csByDensity: Record<string, number> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    csByDensity[density] = (await boxMetrics(csRow)).height;
  }
  expect(csByDensity.micro).toBe(24);
  expect(csByDensity.ultra).toBe(28);
  expect(csByDensity.compact).toBe(32);
  expect(csByDensity.normal).toBe(38);
  for (const capped of CAPPED_TIERS) {
    expect(csByDensity[capped], capped).toBe(38);
  }
  await page.keyboard.press("Escape");

  await applyDensityAttr(page, "compact");
  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  const pop = bookSettingsPop(page);
  await expect(pop).toBeVisible();
  const odPopWidth: Record<string, number> = {};
  const odFlagHeight: Record<string, number> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    odPopWidth[density] = (await boxMetrics(pop)).width;
    odFlagHeight[density] = (await boxMetrics(pop.locator(".od-settings-flag").first())).height;
  }
  expect([odPopWidth.micro, odPopWidth.ultra, odPopWidth.compact, odPopWidth.normal]).toEqual([220, 220, 220, 260]);
  expect([odFlagHeight.micro, odFlagHeight.ultra, odFlagHeight.compact, odFlagHeight.normal]).toEqual([24, 24, 24, 28]);
  for (const capped of CAPPED_TIERS) {
    expect(odPopWidth[capped], capped).toBe(260);
    expect(odFlagHeight[capped], capped).toBe(28);
  }
});

test("최대 밀집에서 설정·메뉴 클릭 대상이 24px 이상·글자가 11px 이상이고 데스크톱 크롬 높이는 불변이다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  const readChrome = () => Promise.all(chromeFrames(page).map((frame) => frame.evaluate((el) => Math.round(el.getBoundingClientRect().height))));
  const baselineChrome = await readChrome();
  for (const density of ["micro", "ultra", "compact", "normal", "max"] as const) {
    await applyDensityAttr(page, density);
    expect(await readChrome(), density).toEqual(baselineChrome);
  }

  await applyDensityAttr(page, "micro");
  await accountMenuButton(page).click();
  await expect(accountMenu(page)).toBeVisible();
  await checkMicroFloors(accountMenu(page));
  await page.keyboard.press("Escape");

  await openSystemSettings(page);
  await settingsDialog(page).getByRole("tab", { name: /^일반/ }).click();
  await checkMicroFloors(settingsDialog(page));
  await page.keyboard.press("Escape");

  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await checkMicroFloors(rightPanel(page));
  await page.keyboard.press("Escape");

  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  await expect(bookSettingsPop(page)).toBeVisible();
  await checkMicroFloors(bookSettingsPop(page));
});

test("1280×600 뷰포트에서 보통·최대 여유 팝오버가 화면 안에 들어가고 밀도 축소 시 topLayer maxHeight가 복원된다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  seedWorkspace(scenario);
  await openDesktop(page);

  for (const density of ["normal", "max"] as const) {
    await applyDensityAttr(page, density);

    await accountMenuButton(page).click();
    await expect(accountMenu(page)).toBeVisible();
    await checkFitsViewport(accountMenu(page), 1280, 600);
    await page.keyboard.press("Escape");

    await activateWindow(page, "10호가");
    await page.getByTestId("book-settings-button").click();
    await expect(bookSettingsPop(page)).toBeVisible();
    await checkFitsViewport(bookSettingsPop(page), 1280, 600);
    await page.keyboard.press("Escape");

    await activateWindow(page, "차트");
    await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
    await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
    await checkFitsViewport(rightPanel(page), 1280, 600);
    await page.keyboard.press("Escape");

    await activateWindow(page, "관심종목");
    await page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]").first().click({ button: "right" });
    const ctxMenu = page.locator('[role="menu"].ui-menu').first();
    await expect(ctxMenu).toBeVisible();
    await checkFitsViewport(ctxMenu, 1280, 600);
    await page.keyboard.press("Escape");
  }

  await applyDensityAttr(page, "normal");
  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  const pop = bookSettingsPop(page);
  await expect(pop).toBeVisible();
  await applyDensityAttr(page, "micro");
  await expect.poll(() => pop.evaluate((el) => el.style.maxHeight)).toBe("");
});

test.describe("390×844 폰 셸", () => {
  test.use(PHONE);

  test("micro 밀도가 저장되어 있어도 폰 시스템 설정 터치 대상이 44px 이상 유지된다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await page.addInitScript((key) => {
      localStorage.setItem(key, "micro");
    }, DENSITY_STORAGE_KEY);
    await page.goto("/?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("html")).toHaveAttribute("data-density", "micro");
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await expect(settingsDialog(page)).toBeVisible();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });
});
