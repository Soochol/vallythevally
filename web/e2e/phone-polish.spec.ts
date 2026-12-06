import type { Locator, Page } from "@playwright/test";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { contrastOf, contrastRatio, inkAndFill, over, resolveColors } from "./contrast";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES } from "./order-window";
import { expectNoHorizontalScroll, expectTextSizes, expectTouchTargets, PHONE } from "./phone";

test.use(PHONE);

function seedWatchlist(scenario: Scenario, symbols = ["005930", "000660", "035420"]) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols, groups: [] } : list)),
  });
}

async function dispatchPointerDrag(locator: Locator, dx: number, dy: number, steps = 4): Promise<void> {
  await locator.evaluate((el, { deltaX, deltaY, stepCount }) => {
    const rect = el.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", button: 0, buttons: 1, clientX: startX, clientY: startY }));
    for (let i = 1; i <= stepCount; i++) {
      const ratio = i / stepCount;
      el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", button: 0, buttons: 1, clientX: startX + deltaX * ratio, clientY: startY + deltaY * ratio }));
    }
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", button: 0, buttons: 0, clientX: startX + deltaX, clientY: startY + deltaY }));
  }, { deltaX: dx, deltaY: dy, stepCount: steps });
}

function sampleBook(code: string, base: number): OrderBook {
  return {
    symbol: code,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 120 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 150 + i * 10 })),
    totalAskQuantity: 1650,
    totalBidQuantity: 1950,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

async function openWatchlist(page: Page) {
  await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "관심종목" }).click();
  const section = page.locator("section[aria-label='관심종목']");
  await expect(section).toContainText("삼성전자");
  return section;
}

test("관심종목 줄은 세로 스크롤을 방해하지 않고 왼쪽 밀기로 빼기를 열며 줄 메뉴의 관심종목에서 빼기를 유지한다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/");
  const watch = await openWatchlist(page);
  const firstRow = watch.locator('li[data-code="005930"]');
  const surface = firstRow.locator("[data-swipe-surface]");

  expect(await surface.evaluate((el) => getComputedStyle(el).touchAction)).toBe("pan-y");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await expectTextSizes(page);

  await dispatchPointerDrag(surface, -4, -60);
  await expect(firstRow.locator("[data-swipe-remove]")).toHaveCount(0);

  await dispatchPointerDrag(surface, -72, 2);
  const alertBtn = firstRow.getByRole("button", { name: "삼성전자 알림 걸기", exact: true });
  await expect(alertBtn).toBeVisible();
  const alertBox = (await alertBtn.boundingBox())!;
  expect(alertBox.width).toBeGreaterThanOrEqual(44);
  expect(alertBox.height).toBeGreaterThanOrEqual(52);
  const removeBtn = firstRow.getByRole("button", { name: "삼성전자 빼기", exact: true });
  await expect(removeBtn).toBeVisible();
  const box = (await removeBtn.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(52);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await removeBtn.click();
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.symbols).toEqual(["000660", "035420"]);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.symbols).toEqual(["005930", "000660", "035420"]);

  const mainBtn = firstRow.locator("[data-main]");
  await mainBtn.focus();
  await mainBtn.press("Shift+F10");
  await page.getByRole("menu", { name: "삼성전자 행 동작" }).getByRole("menuitem", { name: /^관심종목에서 빼기/ }).click();
  await pollSaved(() => scenario.documents.watchlists().lists[0]!.symbols).toEqual(["000660", "035420"]);
});

test("관심종목 편집 모드는 끌기 손잡이 하나로 순서를 바꾸고 위·아래·지우기 단추를 없앤다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/");
  const watch = await openWatchlist(page);
  await watch.getByRole("button", { name: "편집", exact: true }).click();

  await expect(watch.getByRole("button", { name: "삼성전자 위로" })).toHaveCount(0);
  await expect(watch.getByRole("button", { name: "삼성전자 아래로" })).toHaveCount(0);
  await expect(watch.getByRole("button", { name: "삼성전자 지우기" })).toHaveCount(0);

  const handle = watch.getByRole("button", { name: "NAVER 순서 끌기", exact: true });
  await expect(handle).toBeVisible();
  const handleBox = (await handle.boundingBox())!;
  expect(handleBox.width).toBeGreaterThanOrEqual(44);
  expect(handleBox.height).toBeGreaterThanOrEqual(44);
  expect(await handle.evaluate((el) => getComputedStyle(el).touchAction)).toBe("none");

  const firstRowBox = (await watch.locator('li[data-code="005930"]').boundingBox())!;
  const targetY = firstRowBox.y + firstRowBox.height / 2;
  await handle.evaluate((el, destY) => {
    const rect = el.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 2, pointerType: "touch", button: 0, buttons: 1, clientX: startX, clientY: startY }));
    window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 2, pointerType: "touch", button: 0, buttons: 1, clientX: startX, clientY: destY }));
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 2, pointerType: "touch", button: 0, buttons: 0, clientX: startX, clientY: destY }));
  }, targetY);

  await pollSaved(() => scenario.documents.watchlists().lists[0]!.groups[0]!.symbols).toEqual(["035420", "005930", "000660"]);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("휴대폰 차트 지표 범례 줄은 높이 44px 한 덩어리 단추로 동작한다", async ({ page }) => {
  await page.goto("/?screen=stock");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const volumeRow = cell(page).locator("[data-indicator-row]").filter({ hasText: "거래량" });
  await expect(volumeRow).toBeVisible();
  const volumeBox = (await volumeRow.boundingBox())!;
  expect(volumeBox.height).toBeGreaterThanOrEqual(43.5);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "지표", exact: true }).click();
  const addDialog = page.getByRole("dialog", { name: "지표 더하기" });
  await expect(addDialog).toBeVisible();
  await addDialog.getByRole("button", { name: "MA 10", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(addDialog).toHaveCount(0);

  const foldBtn = cell(page).locator("[data-indicator-fold]:visible");
  if (await foldBtn.count()) {
    expect((await foldBtn.first().boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await foldBtn.first().click();
  }
  const maRow = cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 10" });
  await expect(maRow).toBeVisible();
  const maBox = (await maRow.boundingBox())!;
  expect(maBox.height).toBeGreaterThanOrEqual(43.5);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await maRow.click({ position: { x: Math.max(4, maBox.width - 6), y: maBox.height / 2 } });
  await expect(page.getByRole("dialog", { name: "지표 더하기" })).toBeVisible();
});

const THEME_COMBOS = [
  { style: "editorial", theme: "dark" },
  { style: "editorial", theme: "light" },
  { style: "bento", theme: "dark" },
  { style: "bento", theme: "light" },
] as const;

test("Editorial·Bento × Dark·Light 네 조합에서 새 휴대폰 요소의 대비가 기준을 지킨다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", {
    body: { symbol: "005930", upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: sampleBook("005930", 70_000) });
  await page.goto("/?tab=watch");
  const watchSection = page.locator("section[aria-label='관심종목']");
  await expect(watchSection).toContainText("삼성전자");

  for (const { style, theme } of THEME_COMBOS) {
    await page.evaluate(({ s, t }) => {
      document.documentElement.dataset.style = s;
      document.documentElement.dataset.theme = t;
    }, { s: style, t: theme });

    const bgColor = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());

    const activeTab = page.getByRole("navigation", { name: "휴대폰 탭" }).locator('[aria-current="page"]');
    const tabPairs = await inkAndFill(activeTab);
    const tabContrast = await contrastOf(page, tabPairs, bgColor);
    expect(tabContrast[0], `${style}-${theme} active tab`).toBeGreaterThanOrEqual(4.5);

    const firstRow = watchSection.locator('li[data-code="005930"]');
    await dispatchPointerDrag(firstRow.locator("[data-swipe-surface]"), -72, 2);
    const removeBtn = firstRow.getByRole("button", { name: "삼성전자 빼기", exact: true });
    await expect(removeBtn).toBeVisible();
    const removeContrast = await contrastOf(page, await inkAndFill(removeBtn), bgColor);
    expect(removeContrast[0], `${style}-${theme} swipe remove`).toBeGreaterThanOrEqual(4.5);
    await dispatchPointerDrag(firstRow.locator("[data-swipe-surface]"), 72, 0);

    await firstRow.locator("[data-main]").click();
    await expect(page).toHaveURL(/screen=stock/);
    const priceCell = page.locator('[data-book-row="ask"] strong').first();
    await expect(priceCell).toBeVisible();
    const bookColors = await priceCell.evaluate((el) => {
      const panel = el.closest("[data-phone-pane='stock']") ?? document.body;
      return {
        priceColor: getComputedStyle(el).color,
        surfaceBg: getComputedStyle(panel).backgroundColor,
      };
    });
    const [baseRgba, surfaceRgba, priceRgba] = await resolveColors(page, [bgColor, bookColors.surfaceBg, bookColors.priceColor]);
    const stockSurface = over(surfaceRgba!, baseRgba!);
    expect(contrastRatio(over(priceRgba!, stockSurface), stockSurface), `${style}-${theme} book price`).toBeGreaterThanOrEqual(4.5);

    await page.getByRole("button", { name: "지표", exact: true }).click();
    const indicatorDialog = page.getByRole("dialog", { name: "지표 더하기" });
    await expect(indicatorDialog).toBeVisible();
    const handleColors = await indicatorDialog.evaluate((dialog) => {
      const handle = dialog.querySelector("[data-sheet-handle] > span")!;
      return {
        handleBg: getComputedStyle(handle).backgroundColor,
        dialogBg: getComputedStyle(dialog).backgroundColor,
      };
    });
    const [dialogRgba, handleRgba] = await resolveColors(page, [handleColors.dialogBg, handleColors.handleBg]);
    const dialogSurface = over(dialogRgba!, baseRgba!);
    const handleComposite = over(handleRgba!, dialogSurface);
    expect(contrastRatio(handleComposite, dialogSurface), `${style}-${theme} sheet handle`).toBeGreaterThanOrEqual(1.2);
    await page.keyboard.press("Escape");
    await expect(indicatorDialog).toHaveCount(0);

    await page.goBack();
    await expect(watchSection).toBeVisible();
  }
});
