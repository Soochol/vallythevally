import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { DENSITY_STORAGE_KEY, densityStep, type Density } from "../src/persist/density";
import { chartPoint, mirror } from "./drawing-probe";
import { highResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test, withFirstChart } from "./harness";
import { FUNDAMENTAL_FIGURES, pinQuote } from "./order-window";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneMoreItem, PHONE, PHONE_LANDSCAPE } from "./phone";
import { accountMenuButton, openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const ALL_TIERS: readonly Density[] = ["micro", "ultra", "compact", "normal", "spacious", "relaxed", "max"];
const CAPPED_TIERS: readonly Density[] = ["spacious", "relaxed", "max"];
const CODES = ["005930", "000660", "035420"];

const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const accountMenu = (page: Page) => page.getByRole("menu", { name: "계정 메뉴" });
const rightPanel = (page: Page) => page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
const bookSettingsPop = (page: Page) => page.getByTestId("book-settings");
const colorPop = (page: Page) => page.locator(".color-popover");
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

async function openPhoneWithMicro(page: Page, path: string) {
  await page.addInitScript((key) => {
    localStorage.setItem(key, "micro");
  }, DENSITY_STORAGE_KEY);
  await page.goto(path);
  await expect(page.locator("html")).toHaveAttribute("data-density", "micro");
}

async function applyDensityAttr(page: Page, density: Density) {
  await page.evaluate((value) => {
    document.documentElement.dataset.density = value;
  }, density);
}

async function boxMetrics(locator: Locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      fontSize: parseFloat(style.fontSize),
      paddingTop: parseFloat(style.paddingTop),
      paddingRight: parseFloat(style.paddingRight),
      paddingLeft: parseFloat(style.paddingLeft),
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
    const selector = [
      "button",
      "[role=tab]",
      "[role=menuitem]",
      "[role=menuitemradio]",
      "[role=menuitemcheckbox]",
      "[role=switch]",
      "[role=checkbox]",
      "select",
      "input[type=text]",
      "input[type=number]",
      "input[type=search]",
      "input:not([type])",
      "label:has(> input[type=checkbox])",
    ].join(", ");
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const h = Math.round(rect.height);
      const w = Math.round(rect.width);
      if (h < 24 || w < 24) {
        issues.push(`target ${el.tagName.toLowerCase()}.${el.className} ${w}x${h}px`);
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

async function drawSelectedFib(page: Page) {
  await cell(page).focus();
  await page.keyboard.press("F");
  const first = await chartPoint(page, 0.15, 0.3);
  const second = await chartPoint(page, 0.35, 0.6);
  await page.mouse.move(first.x, first.y, { steps: 4 });
  await page.mouse.click(first.x, first.y);
  await page.mouse.move(second.x, second.y, { steps: 4 });
  await page.mouse.click(second.x, second.y);
  await expect.poll(async () => (await mirror(page)).some((d) => d.tool === "fib" && d.selected)).toBe(true);
}

async function openFibDetails(page: Page): Promise<Locator> {
  await drawSelectedFib(page);
  await page.getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const details = page.getByRole("dialog", { name: "피보나치 되돌림 세부 설정", exact: true });
  await expect(details).toBeVisible();
  return details;
}

async function openClampedFibColorPicker(page: Page): Promise<Locator> {
  const details = await openFibDetails(page);
  await page.setViewportSize({ width: 1280, height: 420 });
  await applyDensityAttr(page, "normal");
  await details.locator(".color-trigger").first().click();
  const picker = colorPop(page);
  await expect(picker).toBeVisible();
  await expect.poll(() => picker.evaluate((el) => el.style.maxHeight)).not.toBe("");
  return picker;
}

async function sampleRaf(locator: Locator, frames = 6): Promise<{ top: string; maxHeight: string; scrollTop: number }[]> {
  return locator.evaluate(
    (el, count) =>
      new Promise<{ top: string; maxHeight: string; scrollTop: number }[]>((resolve) => {
        const seen: { top: string; maxHeight: string; scrollTop: number }[] = [];
        const step = () => {
          seen.push({ top: el.style.top, maxHeight: el.style.maxHeight, scrollTop: Math.round(el.scrollTop) });
          if (seen.length >= count) resolve(seen);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    frames,
  );
}

test("계정 메뉴가 4묶음 조작 밀도·상한 일치·compact 8px 여백 기준선을 따른다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await accountMenuButton(page).click();
  const menu = accountMenu(page);
  await expect(menu).toBeVisible();
  const byDensity: Record<string, { height: number; fontSize: number; pad: number }> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    const item = await boxMetrics(menu.locator(".acct-item").first());
    const pop = await boxMetrics(menu);
    byDensity[density] = { height: item.height, fontSize: item.fontSize, pad: pop.paddingTop };
  }
  expect(byDensity.micro).toEqual({ height: 28, fontSize: 11, pad: 5 });
  expect(byDensity.ultra).toEqual({ height: 32, fontSize: 12, pad: 6 });
  expect(byDensity.compact).toEqual({ height: 36, fontSize: 13, pad: 8 });
  expect(byDensity.normal).toEqual({ height: 40, fontSize: 14, pad: 12 });
  for (const capped of CAPPED_TIERS) {
    expect(byDensity[capped], capped).toEqual(byDensity.normal);
  }
});

test("시스템 설정 일반·데이터·단축키 탭이 4묶음 밀도·카드 대칭 패딩·단축키 칩 비대칭 패딩·고정 헤더 정렬을 유지한다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await openSystemSettings(page);
  const dialog = settingsDialog(page);
  await dialog.getByRole("tab", { name: /^일반/ }).click();
  const slider = dialog.getByRole("slider", { name: "목록 밀도", exact: true });
  const navTab = dialog.locator('nav [role="tab"]').first();
  const tabByDensity: Record<string, { height: number; fontSize: number }> = {};
  for (const density of ALL_TIERS) {
    await slider.fill(String(densityStep(density)));
    const m = await boxMetrics(navTab);
    tabByDensity[density] = { height: m.height, fontSize: m.fontSize };
  }
  expect(tabByDensity.micro).toEqual({ height: 28, fontSize: 12 });
  expect(tabByDensity.ultra).toEqual({ height: 32, fontSize: 13 });
  expect(tabByDensity.compact).toEqual({ height: 36, fontSize: 14 });
  expect(tabByDensity.normal).toEqual({ height: 40, fontSize: 14 });
  for (const capped of CAPPED_TIERS) {
    expect(tabByDensity[capped], capped).toEqual(tabByDensity.normal);
  }

  await dialog.getByRole("tab", { name: /^데이터/ }).click();
  await applyDensityAttr(page, "compact");
  const cardPad = await boxMetrics(dialog.locator("section.sys-card").first());
  expect(cardPad.paddingTop).toBe(16);
  expect(cardPad.paddingLeft).toBe(16);
  await applyDensityAttr(page, "micro");
  const microCardPad = await boxMetrics(dialog.locator("section.sys-card").first());
  expect(microCardPad.paddingTop).toBe(10);
  expect(microCardPad.paddingLeft).toBe(10);

  await dialog.getByRole("tab", { name: /^단축키/ }).click();
  const scrollBody = dialog.locator(".sys-body");
  for (const density of ["micro", "ultra", "compact", "normal"] as const) {
    await applyDensityAttr(page, density);
    const scrollCheck = await scrollBody.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollCheck.scrollWidth, density).toBeLessThanOrEqual(scrollCheck.clientWidth);
  }
  await applyDensityAttr(page, "compact");
  const groupH3 = await boxMetrics(dialog.locator("section[aria-label] h3").first());
  expect(groupH3.fontSize).toBe(12);
  const keyChip = await boxMetrics(dialog.locator(".sys-keychip:not(.sys-keychip-add)").first());
  expect(keyChip.paddingLeft).toBe(8);
  expect(keyChip.paddingRight).toBe(4);
});

test("우클릭 메뉴가 4묶음 조작 밀도와 상한 일치를 따른다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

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

test("호가 설정 팝오버의 세그먼트·폭·글자가 4묶음 밀도와 compact 기준선을 따른다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  const pop = bookSettingsPop(page);
  await expect(pop).toBeVisible();
  const odPopWidth: Record<string, number> = {};
  const odPopFont: Record<string, number> = {};
  const segFont: Record<string, number> = {};
  const segPad: Record<string, number> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    const popBox = await boxMetrics(pop);
    const segBox = await boxMetrics(pop.locator(".od-spacing-seg .ui-seg-item").first());
    odPopWidth[density] = popBox.width;
    odPopFont[density] = popBox.fontSize;
    segFont[density] = segBox.fontSize;
    segPad[density] = segBox.paddingLeft;
  }
  expect([odPopWidth.micro, odPopWidth.ultra, odPopWidth.compact, odPopWidth.normal]).toEqual([220, 220, 220, 260]);
  expect([odPopFont.micro, odPopFont.ultra, odPopFont.compact, odPopFont.normal]).toEqual([11, 11, 11, 12]);
  expect([segFont.micro, segFont.ultra, segFont.compact, segFont.normal]).toEqual([11, 11, 12, 13]);
  expect([segPad.micro, segPad.ultra, segPad.compact, segPad.normal]).toEqual([2, 3, 4, 6]);
  for (const capped of CAPPED_TIERS) {
    expect(odPopWidth[capped], capped).toBe(260);
    expect(segFont[capped], capped).toBe(13);
  }
});

test("차트 설정 패널·지표 상세·bento 세그먼트가 4묶음 밀도를 따른다", async ({ scenario, page }) => {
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
  expect([detailByDensity.micro, detailByDensity.ultra, detailByDensity.compact, detailByDensity.normal]).toEqual([28, 32, 36, 40]);
  for (const capped of CAPPED_TIERS) {
    expect(detailByDensity[capped], capped).toBe(40);
  }

  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  const csRow = rightPanel(page).locator(".cs-row").first();
  await expect(csRow).toBeVisible();
  const csByDensity: Record<string, number> = {};
  for (const density of ALL_TIERS) {
    await applyDensityAttr(page, density);
    csByDensity[density] = (await boxMetrics(csRow)).height;
  }
  expect([csByDensity.micro, csByDensity.ultra, csByDensity.compact, csByDensity.normal]).toEqual([24, 28, 32, 38]);
  for (const capped of CAPPED_TIERS) {
    expect(csByDensity[capped], capped).toBe(38);
  }

  await page.evaluate(() => {
    document.documentElement.dataset.style = "bento";
  });
  const segItem = rightPanel(page).locator(".ui-seg .ui-seg-item").first();
  await applyDensityAttr(page, "micro");
  const bentoMicro = await boxMetrics(segItem);
  await applyDensityAttr(page, "normal");
  const bentoNormal = await boxMetrics(segItem);
  expect(bentoNormal.fontSize).toBeGreaterThan(bentoMicro.fontSize);
  expect(bentoNormal.paddingLeft).toBeGreaterThan(bentoMicro.paddingLeft);
});

test("데스크톱 크롬 높이는 모든 밀도에서 불변이다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  const readChrome = () => Promise.all(chromeFrames(page).map((frame) => frame.evaluate((el) => Math.round(el.getBoundingClientRect().height))));
  const baseline = await readChrome();
  for (const density of ["micro", "ultra", "compact", "normal", "max"] as const) {
    await applyDensityAttr(page, density);
    expect(await readChrome(), density).toEqual(baseline);
  }
});

test("최대 밀집에서 계정 메뉴와 시스템 설정(일반·단축키)의 클릭 대상이 24px 이상이고 글자가 11px 이상이다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);
  await applyDensityAttr(page, "micro");

  await accountMenuButton(page).click();
  await expect(accountMenu(page)).toBeVisible();
  await checkMicroFloors(accountMenu(page));
  await page.keyboard.press("Escape");

  await openSystemSettings(page);
  await settingsDialog(page).getByRole("tab", { name: /^일반/ }).click();
  await checkMicroFloors(settingsDialog(page));
  await settingsDialog(page).getByRole("tab", { name: /^단축키/ }).click();
  await checkMicroFloors(settingsDialog(page));
});

test("최대 밀집에서 관심종목 열·호가 설정 팝오버의 클릭 대상이 24px 이상이고 글자가 11px 이상이다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);
  await applyDensityAttr(page, "micro");

  await page.getByRole("button", { name: "관심종목 열 설정", exact: true }).click();
  const watchPop = page.getByRole("dialog", { name: "관심종목 열 설정", exact: true });
  await expect(watchPop).toBeVisible();
  await checkMicroFloors(watchPop);
  await page.keyboard.press("Escape");

  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  await expect(bookSettingsPop(page)).toBeVisible();
  await checkMicroFloors(bookSettingsPop(page));
});

test("300px 차트 설정 패널과 확장한 ColorTable의 모든 클릭 대상·.color-cell이 데스크톱 24px 하한을 지킨다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  await expect(rightPanel(page)).toBeVisible();
  await applyDensityAttr(page, "micro");
  await checkMicroFloors(rightPanel(page));
  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await checkMicroFloors(rightPanel(page));

  await cell(page).locator('[data-indicator-row="m20"] [data-indicator-token]').click();
  const panel = rightPanel(page);
  await panel.locator(".ma-dot").first().click();
  await panel.getByRole("button", { name: "색 더 보기", exact: true }).click();
  await expect(panel.getByRole("group", { name: "색상표", exact: true })).toBeVisible();
  await checkMicroFloors(panel);

  for (const density of ["micro", "compact", "normal"] as const) {
    await applyDensityAttr(page, density);
    const minCell = await panel.locator(".color-table-cells .color-cell").evaluateAll((els) => {
      let minWidth = Number.POSITIVE_INFINITY;
      let minHeight = Number.POSITIVE_INFINITY;
      for (const el of els) {
        const rect = el.getBoundingClientRect();
        minWidth = Math.min(minWidth, rect.width);
        minHeight = Math.min(minHeight, rect.height);
      }
      return { minWidth, minHeight, count: els.length };
    });
    expect(minCell.count, density).toBeGreaterThanOrEqual(40);
    expect(minCell.minWidth, density).toBeGreaterThanOrEqual(24);
    expect(minCell.minHeight, density).toBeGreaterThanOrEqual(24);
  }
});

test("최대 밀집에서 피보나치 빠른 수준과 드로잉 세부 설정(스타일·보이기 탭)의 클릭 대상이 24px 이상이다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);
  await applyDensityAttr(page, "micro");

  await drawSelectedFib(page);
  await page.getByRole("button", { name: "피보나치 수준 빠른 설정", exact: true }).click();
  const quickFib = page.getByRole("dialog", { name: "피보나치 수준", exact: true });
  await expect(quickFib).toBeVisible();
  await checkMicroFloors(quickFib);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const details = page.getByRole("dialog", { name: "피보나치 되돌림 세부 설정", exact: true });
  await expect(details).toBeVisible();
  await checkMicroFloors(details);

  await details.getByRole("tab", { name: "보이기", exact: true }).click();
  await expect(details.locator(".draw-visibility-all")).toBeVisible();
  await checkMicroFloors(details);
});

test("드로잉 템플릿 버튼 높이가 4묶음 조작 밀도를 따른다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  const details = await openFibDetails(page);
  await details.getByRole("button", { name: "템플릿", exact: true }).click();
  const tplPop = page.getByRole("dialog", { name: "스타일 템플릿", exact: true });
  await expect(tplPop).toBeVisible();
  const tplHeights: Record<string, number> = {};
  for (const density of ["micro", "compact", "normal"] as const) {
    await applyDensityAttr(page, density);
    tplHeights[density] = (await boxMetrics(tplPop.locator(".draw-tpl-actions .draw-tpl-apply").first())).height;
  }
  expect(tplHeights).toEqual({ micro: 26, compact: 30, normal: 34 });
});

for (const density of ["normal", "max"] as const) {
  test(`1280×600 뷰포트에서 ${density} 밀도 설정 팝오버와 메뉴가 화면 안에 들어간다`, async ({ scenario, page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    seedWorkspace(scenario);
    await openDesktop(page);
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
  });
}

test("1280×420에서 클램프된 minTop 색상 피커가 무진동으로 고정되고 뷰포트 확대·밀도 축소 시 maxHeight가 복원된다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  const picker = await openClampedFibColorPicker(page);
  const samples = await sampleRaf(picker);
  expect(new Set(samples.map((frame) => `${frame.top}|${frame.maxHeight}`)).size).toBe(1);

  await page.setViewportSize({ width: 1280, height: 900 });
  await applyDensityAttr(page, "micro");
  await expect.poll(() => picker.evaluate((el) => el.style.maxHeight)).toBe("");
  await checkMicroFloors(picker);
});

test("1280×420에서 클램프된 minTop 색상 피커 내부를 휠 스크롤하면 scrollTop이 유지되고 하단 컨트롤을 누를 수 있다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  const picker = await openClampedFibColorPicker(page);
  await expect.poll(() => picker.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  const box = (await picker.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => picker.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  const frames = await sampleRaf(picker);
  expect(frames.every((frame) => frame.scrollTop > 0)).toBe(true);

  const bottomCell = picker.locator(".color-cell").last();
  await bottomCell.scrollIntoViewIfNeeded();
  await bottomCell.click();
  await expect(bottomCell).toHaveAttribute("aria-pressed", "true");
});

test("bento와 editorial 모두에서 boxed Segmented 모양과 DrawingDetails 탭 모양이 깨지지 않는다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await cell(page).locator('[data-indicator-row="m20"] [data-indicator-token]').click();
  const boxedSeg = rightPanel(page).locator('.ui-seg[data-variant="boxed"]').first();
  await expect(boxedSeg).toBeVisible();

  await page.evaluate(() => {
    document.documentElement.dataset.style = "bento";
  });
  const bentoSeg = await boxedSeg.evaluate((seg) => {
    const activeItem = seg.querySelector<HTMLElement>('.ui-seg-item[aria-pressed="true"], .ui-seg-item[aria-checked="true"]') ?? seg.querySelector<HTMLElement>(".ui-seg-item")!;
    return {
      segRadius: getComputedStyle(seg).borderTopLeftRadius,
      itemRadius: getComputedStyle(activeItem).borderTopLeftRadius,
      itemBorderBottom: getComputedStyle(activeItem).borderBottomWidth,
    };
  });
  expect(bentoSeg).toEqual({ segRadius: "999px", itemRadius: "999px", itemBorderBottom: "0px" });

  await page.evaluate(() => {
    document.documentElement.dataset.style = "editorial";
  });
  const editorialSeg = await boxedSeg.evaluate((seg) => {
    const activeItem = seg.querySelector<HTMLElement>('.ui-seg-item[aria-pressed="true"], .ui-seg-item[aria-checked="true"]') ?? seg.querySelector<HTMLElement>(".ui-seg-item")!;
    return { itemRadius: getComputedStyle(activeItem).borderTopLeftRadius };
  });
  expect(editorialSeg.itemRadius).toBe("2px");

  const details = await openFibDetails(page);
  const drawTabs = details.locator(".draw-tabs");
  await expect(drawTabs.locator("button").first()).toBeVisible();

  const readDrawTabs = () =>
    drawTabs.evaluate((tabs) => {
      const tabBtn = tabs.querySelector<HTMLElement>("button")!;
      const tabsStyle = getComputedStyle(tabs);
      const btnStyle = getComputedStyle(tabBtn);
      return {
        tabsBorderBottom: tabsStyle.borderBottomWidth,
        tabsPadTop: parseFloat(tabsStyle.paddingTop),
        tabsPadBottom: parseFloat(tabsStyle.paddingBottom),
        tabHeight: Math.round(tabBtn.getBoundingClientRect().height),
        tabRadius: btnStyle.borderTopLeftRadius,
        tabPadTop: parseFloat(btnStyle.paddingTop),
        tabPadBottom: parseFloat(btnStyle.paddingBottom),
        tabPadLeft: parseFloat(btnStyle.paddingLeft),
        tabPadRight: parseFloat(btnStyle.paddingRight),
      };
    });

  await page.evaluate(() => {
    document.documentElement.dataset.style = "bento";
  });
  await applyDensityAttr(page, "compact");
  expect(await readDrawTabs()).toEqual({
    tabsBorderBottom: "0px",
    tabsPadTop: 8,
    tabsPadBottom: 8,
    tabHeight: 30,
    tabRadius: "999px",
    tabPadTop: 0,
    tabPadBottom: 0,
    tabPadLeft: 12,
    tabPadRight: 12,
  });

  await applyDensityAttr(page, "normal");
  expect(await readDrawTabs()).toEqual({
    tabsBorderBottom: "0px",
    tabsPadTop: 12,
    tabsPadBottom: 12,
    tabHeight: 34,
    tabRadius: "999px",
    tabPadTop: 0,
    tabPadBottom: 0,
    tabPadLeft: 16,
    tabPadRight: 16,
  });

  await page.evaluate(() => {
    document.documentElement.dataset.style = "editorial";
  });
  await applyDensityAttr(page, "compact");
  const editorialCompact = await readDrawTabs();
  expect(editorialCompact).toEqual({
    tabsBorderBottom: "1px",
    tabsPadTop: 0,
    tabsPadBottom: 0,
    tabHeight: 36,
    tabRadius: "2px",
    tabPadTop: 0,
    tabPadBottom: 4,
    tabPadLeft: 6,
    tabPadRight: 6,
  });

  await applyDensityAttr(page, "normal");
  const editorialNormal = await readDrawTabs();
  expect(editorialNormal).toEqual({
    tabsBorderBottom: "1px",
    tabsPadTop: 0,
    tabsPadBottom: 0,
    tabHeight: 40,
    tabRadius: "2px",
    tabPadTop: 0,
    tabPadBottom: 6,
    tabPadLeft: 6,
    tabPadRight: 6,
  });

  const baseEditorialTabs = await details.evaluate((host) => {
    const probe = document.createElement("div");
    probe.className = "ui-tabs";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-selected", "true");
    btn.textContent = "표본";
    probe.appendChild(btn);
    host.appendChild(probe);
    const tabsStyle = getComputedStyle(probe);
    const btnStyle = getComputedStyle(btn);
    const result = {
      tabsPadTop: parseFloat(tabsStyle.paddingTop),
      tabsPadBottom: parseFloat(tabsStyle.paddingBottom),
      btnPadLeft: parseFloat(btnStyle.paddingLeft),
      btnPadRight: parseFloat(btnStyle.paddingRight),
      btnHeight: Math.round(btn.getBoundingClientRect().height),
    };
    probe.remove();
    return result;
  });
  expect(baseEditorialTabs).toEqual({
    tabsPadTop: 0,
    tabsPadBottom: 0,
    btnPadLeft: 6,
    btnPadRight: 6,
    btnHeight: 40,
  });
});

test("micro 밀도에서 시스템 설정의 수집 현황판 형제 카드와 데이터 탭 카드가 같은 패딩·글자 규격을 따른다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  scenario.reply("/api/collector/access", { body: { access: "allowed" } });
  scenario.reply("/api/collector/status", {
    body: {
      judgment: "healthy",
      sent_at: "2026-11-18T09:30:12+09:00",
      received_at: Date.parse("2026-11-18T09:30:12+09:00") / 1000,
      status: {
        date: 20261118,
        phase: "collecting",
        today: { planned_stocks: 100, receiving_stocks: 90, register_failed_batches: 0, disconnected_stocks: 0, handed_off_stocks: 0, excluded_stocks: 0 },
        keys: [],
        universe_changes: { added: [], removed: [], renamed: [], halt_started: [], halt_lifted: [] },
        observation_day: { verdict: "observed", reasons: ["평일"] },
        alerts: [],
      },
    },
  });
  scenario.reply("/api/collector/coverage", { body: { sent_at: "2026-11-18T09:30:12+09:00", days: [] } });
  scenario.reply("/api/collector/disk", { body: { sent_at: "2026-11-18T09:30:12+09:00", disk: { filesystem: null, raw: [], store: [] } } });
  await openDesktop(page);

  await openSystemSettings(page);
  await settingsDialog(page).getByRole("tab", { name: /^데이터/ }).click();
  await applyDensityAttr(page, "micro");
  const dataCard = await settingsDialog(page).locator("section.sys-card").first().evaluate((el) => ({
    padTop: parseFloat(getComputedStyle(el).paddingTop),
    headingFs: parseFloat(getComputedStyle(el.querySelector("h3")!).fontSize),
  }));
  expect(dataCard).toEqual({ padTop: 10, headingFs: 12 });

  await settingsDialog(page).getByRole("tab", { name: /^수집 현황판/ }).click();
  const todaySection = settingsDialog(page).locator('section[aria-labelledby="collector-today"]');
  await expect(todaySection).toBeVisible();
  const collectorCards = await settingsDialog(page).evaluate(() => {
    const read = (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector)!;
      const note = el.querySelector<HTMLElement>("h3 + span");
      return {
        padTop: parseFloat(getComputedStyle(el).paddingTop),
        headingFs: parseFloat(getComputedStyle(el.querySelector("h3")!).fontSize),
        noteFs: note ? parseFloat(getComputedStyle(note).fontSize) : null,
      };
    };
    return {
      today: read('section[aria-labelledby="collector-today"]'),
      coverage: read('section[aria-labelledby="collector-coverage"]'),
    };
  });
  expect(collectorCards.today).toEqual({ padTop: dataCard.padTop, headingFs: dataCard.headingFs, noteFs: 11 });
  expect(collectorCards.coverage).toEqual({ padTop: dataCard.padTop, headingFs: dataCard.headingFs, noteFs: 11 });
});

test.describe("390×844 폰 셸", () => {
  test.use(PHONE);

  test("micro 밀도가 저장되어 있어도 폰 시스템 설정 계좌(8050 확인 체크박스 포함)·일반 탭 터치 대상이 44px 이상이다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    scenario.live.kiwoomLink = {
      ...scenario.live.kiwoomLink,
      state: "failed",
      problem: "authBlocked8050",
      message: "지정단말기 인증 거절(8050)",
      retryAt: null,
      needsAcknowledgement: true,
      registeredIp: { ip: "203.0.113.7", at: 1 },
    };
    await openPhoneWithMicro(page, "/?tab=me");
    await expect(page.locator("[data-phone-pane='me']")).toBeVisible();

    await openPhoneMoreItem(page, "증권사 · 계좌");
    await expect(settingsDialog(page)).toBeVisible();
    const confirmCheckbox = settingsDialog(page).getByRole("checkbox", { name: /공인 IP를 등록했습니다/ });
    await expect(confirmCheckbox).toBeVisible();
    const confirmOverflow = await settingsDialog(page).locator(".sys-confirm-row").first().evaluate((row) => {
      const card = row.closest("section")!;
      return Math.round(row.getBoundingClientRect().left - card.getBoundingClientRect().left);
    });
    expect(confirmOverflow).toBeGreaterThanOrEqual(0);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await settingsDialog(page).getByRole("button", { name: "시스템 설정 목록으로", exact: true }).click();
    await settingsDialog(page).getByRole("tab", { name: /^일반/ }).click();
    const resetBtn = settingsDialog(page).getByRole("button", { name: "기본값", exact: true });
    await expect(resetBtn).toBeEnabled();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });

  test("micro 밀도가 저장되어 있어도 폰 지표 시트 터치 대상이 44px 이상이다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await openPhoneWithMicro(page, "/?screen=stock&code=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    await cell(page).getByRole("button", { name: /^지표 / }).click();
    await cell(page).getByRole("button", { name: "이동평균 단순 5 설정 열기", exact: true }).click();
    const indDialog = page.getByRole("dialog", { name: "지표 더하기", exact: true });
    await expect(indDialog).toBeVisible();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });

  test("micro 밀도가 저장되어 있어도 폰 관심종목·스크리너 열 팝오버 터치 대상이 44px 이상이다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    screenerScenario(scenario, { status: readyStatus(), result: highResult() });
    scenario.documents.saveScreens({
      revision: 1,
      screens: [{ id: "phone-col", name: "기본 식", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }],
    });
    await openPhoneWithMicro(page, "/?tab=watch");

    await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await openPhoneMoreItem(page, "스크리너");
    const screener = page.locator("aside[aria-label='스크리너']");
    await expect(screener).toBeVisible();
    await screener.getByRole("button", { name: /실행/ }).click();
    const screenerColBtn = screener.getByRole("button", { name: "스크리너 열 설정", exact: true });
    await expect(screenerColBtn).toBeVisible();
    await screenerColBtn.click();
    const screenerPop = page.getByRole("dialog", { name: "스크리너 열 설정", exact: true });
    await expect(screenerPop).toBeVisible();
    await screenerPop.getByRole("checkbox").first().click();
    await expect(screenerPop.getByRole("button", { name: "기본으로", exact: true })).toBeVisible();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });

  test("bento와 editorial 모두에서 390×844 폰 /market 탭 버튼이 44px 터치 하한을 지킨다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await openPhoneWithMicro(page, "/market");
    const mkTabs = page.locator(".mk-tabs button");
    await expect(mkTabs.first()).toBeVisible();

    for (const style of ["bento", "editorial"] as const) {
      await page.evaluate((value) => {
        document.documentElement.dataset.style = value;
      }, style);
      const heights = await mkTabs.evaluateAll((buttons) =>
        buttons.map((button) => Math.round(button.getBoundingClientRect().height)),
      );
      expect(heights.length, style).toBeGreaterThanOrEqual(4);
      for (const height of heights) {
        expect(height, style).toBeGreaterThanOrEqual(44);
      }
    }
  });
});

test.describe("844×390 가로 폰 셸", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 폰 단축키 탭에서 .sys-sticky-head가 가로로 넘치지 않는다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await openPhoneWithMicro(page, "/?tab=me");
    await expect(page.locator("[data-phone-pane='me']")).toBeVisible();

    await openPhoneMoreItem(page, "증권사 · 계좌");
    await expect(settingsDialog(page)).toBeVisible();
    await settingsDialog(page).getByRole("button", { name: "시스템 설정 목록으로", exact: true }).click();
    await settingsDialog(page).getByRole("tab", { name: /^단축키/ }).click();
    await expect(settingsDialog(page).locator(".sys-sticky-head")).toBeVisible();

    const scrollCheck = await settingsDialog(page).locator(".sys-body").evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(scrollCheck.scrollWidth).toBeLessThanOrEqual(scrollCheck.clientWidth);
    await expectNoHorizontalScroll(page);
  });
});
