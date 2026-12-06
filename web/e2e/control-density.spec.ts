import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { DENSITY_STORAGE_KEY, densityStep, type Density } from "../src/persist/density";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test, withFirstChart } from "./harness";
import { chartPoint, mirror } from "./drawing-probe";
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

test("시스템 설정 일반·단축키 탭이 4묶음 밀도와 유틸리티 계층·대칭 카드 패딩·고정 헤더 정렬을 유지한다", async ({ scenario, page }) => {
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
  const cardPad = await boxMetrics(dialog.locator("section.p-4").first());
  expect(cardPad.paddingTop).toBe(16);
  expect(cardPad.paddingLeft).toBe(16);
  await applyDensityAttr(page, "micro");
  const microCardPad = await boxMetrics(dialog.locator("section.p-4").first());
  expect(microCardPad.paddingTop).toBe(10);
  expect(microCardPad.paddingLeft).toBe(10);

  await dialog.getByRole("tab", { name: /^단축키/ }).click();
  const scrollBody = dialog.locator("> .sys-dialog > section > div");
  for (const density of ["micro", "ultra", "compact", "normal"] as const) {
    await applyDensityAttr(page, density);
    const scrollCheck = await scrollBody.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollCheck.scrollWidth, density).toBeLessThanOrEqual(scrollCheck.clientWidth);
  }
  await applyDensityAttr(page, "compact");
  const groupH3 = await boxMetrics(dialog.locator("section[aria-label] h3.text-s").first());
  expect(groupH3.fontSize).toBe(12);
});

test("우클릭 메뉴와 호가 설정 팝오버의 세그먼트·폭·글자가 4묶음 밀도와 compact 기준선을 따른다", async ({ scenario, page }) => {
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
  await page.keyboard.press("Escape");

  await applyDensityAttr(page, "compact");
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

test("최대 밀집에서 계정 메뉴·시스템 설정(일반·단축키)·호가·관심종목 열·차트 설정의 클릭 대상이 24px 이상이고 글자가 11px 이상이다", async ({ scenario, page }) => {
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
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "관심종목 열 설정", exact: true }).click();
  const watchPop = page.getByRole("dialog", { name: "관심종목 열 설정", exact: true });
  await expect(watchPop).toBeVisible();
  await checkMicroFloors(watchPop);
  await page.keyboard.press("Escape");

  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  await expect(rightPanel(page)).toBeVisible();
  await checkMicroFloors(rightPanel(page));
  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await checkMicroFloors(rightPanel(page));
  await page.keyboard.press("Escape");

  await activateWindow(page, "10호가");
  await page.getByTestId("book-settings-button").click();
  await expect(bookSettingsPop(page)).toBeVisible();
  await checkMicroFloors(bookSettingsPop(page));
});

test("1280×600 뷰포트에서 보통·최대 여유 설정 팝오버와 메뉴가 화면 안에 들어간다", async ({ scenario, page }) => {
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
});

test("드로잉 세부 설정·템플릿·minTop 색상 피커가 밀도·하한·무진동 maxHeight 복원을 만족한다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await cell(page).focus();
  await page.keyboard.press("F");
  const first = await chartPoint(page, 0.15, 0.3);
  const second = await chartPoint(page, 0.35, 0.6);
  await page.mouse.move(first.x, first.y, { steps: 4 });
  await page.mouse.click(first.x, first.y);
  await page.mouse.move(second.x, second.y, { steps: 4 });
  await page.mouse.click(second.x, second.y);
  await expect.poll(async () => (await mirror(page)).some((d) => d.tool === "fib" && d.selected)).toBe(true);

  await page.getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const details = page.getByRole("dialog", { name: "피보나치 되돌림 세부 설정", exact: true });
  await expect(details).toBeVisible();

  await applyDensityAttr(page, "micro");
  await checkMicroFloors(details);

  await details.getByRole("button", { name: "템플릿", exact: true }).click();
  const tplPop = page.getByRole("dialog", { name: "스타일 템플릿", exact: true });
  await expect(tplPop).toBeVisible();
  const tplHeights: Record<string, number> = {};
  for (const density of ["micro", "compact", "normal"] as const) {
    await applyDensityAttr(page, density);
    tplHeights[density] = (await boxMetrics(tplPop.locator(".draw-tpl-actions .draw-tpl-apply").first())).height;
  }
  expect(tplHeights).toEqual({ micro: 26, compact: 30, normal: 34 });
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 420 });
  await applyDensityAttr(page, "normal");
  await details.locator(".color-trigger").first().click();
  const picker = colorPop(page);
  await expect(picker).toBeVisible();

  await expect.poll(() => picker.evaluate((el) => el.style.maxHeight)).not.toBe("");
  const samples = await picker.evaluate(
    (el) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        const step = () => {
          seen.push(`${el.style.top}|${el.style.maxHeight}`);
          if (seen.length >= 6) resolve(seen);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  expect(new Set(samples).size).toBe(1);

  await page.setViewportSize({ width: 1280, height: 900 });
  await applyDensityAttr(page, "micro");
  await expect.poll(() => picker.evaluate((el) => el.style.maxHeight)).toBe("");
  await checkMicroFloors(picker);
});

test("1280×420 뷰포트에서 클램프된 minTop 색상 피커 내부를 휠 스크롤하면 scrollTop이 유지되고 하단 컨트롤을 누를 수 있다", async ({ scenario, page }) => {
  seedWorkspace(scenario);
  await openDesktop(page);

  await cell(page).focus();
  await page.keyboard.press("F");
  const first = await chartPoint(page, 0.15, 0.3);
  const second = await chartPoint(page, 0.35, 0.6);
  await page.mouse.move(first.x, first.y, { steps: 4 });
  await page.mouse.click(first.x, first.y);
  await page.mouse.move(second.x, second.y, { steps: 4 });
  await page.mouse.click(second.x, second.y);
  await expect.poll(async () => (await mirror(page)).some((d) => d.tool === "fib" && d.selected)).toBe(true);

  await page.getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const details = page.getByRole("dialog", { name: "피보나치 되돌림 세부 설정", exact: true });
  await expect(details).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 420 });
  await applyDensityAttr(page, "normal");
  await details.locator(".color-trigger").first().click();
  const picker = colorPop(page);
  await expect(picker).toBeVisible();
  await expect.poll(() => picker.evaluate((el) => el.style.maxHeight)).not.toBe("");
  await expect.poll(() => picker.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  const box = (await picker.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => picker.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  const rafScrollTops = await picker.evaluate(
    (el) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        const step = () => {
          seen.push(Math.round(el.scrollTop));
          if (seen.length >= 6) resolve(seen);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  expect(rafScrollTops.every((top) => top > 0)).toBe(true);

  const bottomCell = picker.locator(".color-cell").last();
  await bottomCell.scrollIntoViewIfNeeded();
  await bottomCell.click();
  await expect(bottomCell).toHaveAttribute("aria-pressed", "true");
});

test.describe("390×844 폰 셸", () => {
  test.use(PHONE);

  test("micro 밀도가 저장되어 있어도 폰 시스템 설정 계좌·일반 탭(기본값 버튼 포함) 터치 대상이 44px 이상 유지된다", async ({ scenario, page }) => {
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

    await settingsDialog(page).getByRole("button", { name: "시스템 설정 목록으로", exact: true }).click();
    await settingsDialog(page).getByRole("tab", { name: /^일반/ }).click();
    const resetBtn = settingsDialog(page).getByRole("button", { name: "기본값", exact: true });
    await expect(resetBtn).toBeEnabled();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });
});
