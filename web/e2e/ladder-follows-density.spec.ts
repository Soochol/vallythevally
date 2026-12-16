import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DEFAULT_ORDER_SETTINGS, ORDER_SETTINGS_VERSION } from "../src/layout/windows/orderSettings";
import { DENSITY_STORAGE_KEY, densityStep, type Density } from "../src/persist/density";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, SETTINGS, askAtLastSnapshot, cellAt, openOrderWindow, ordersOn, pickLadderSpacing, pinQuote, test, tradingApi, win, writesTo } from "./order-window";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const ladderRows = (page: Page) => win(page).locator(".mw-lr");
const rowHeight = (page: Page) => ladderRows(page).first().evaluate((row) => Math.round(row.getBoundingClientRect().height));
const rowFontSize = (page: Page) => ladderRows(page).first().evaluate((row) => parseFloat(getComputedStyle(row).fontSize));

async function pickGlobalDensity(page: Page, target: Density) {
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  await dialog(page).getByRole("slider", { name: "목록 밀도", exact: true }).fill(String(densityStep(target)));
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
}

test("목록 밀도를 따르는 호가주문창은 전역 7단계 목록 밀도와 1:1 연동하고 각 밀도에서 클릭이 맞는 가격에 닿는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);

  await expect(win(page)).toHaveAttribute("data-ladder-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(21);
  await expect.poll(() => rowFontSize(page)).toBe(13);

  await page.getByLabel("수량", { exact: true }).fill("5");
  await cellAt(page, "buy", BASE - 100).dblclick();
  await pollSaved(() => writesTo(api, "place").length).toBe(1);
  expect(writesTo(api, "place").at(-1)?.body).toMatchObject({ side: "buy", price: BASE - 100, quantity: 5 });

  await pickGlobalDensity(page, "micro");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(() => rowHeight(page)).toBe(16);
  await expect.poll(() => rowFontSize(page)).toBe(11);
  await cellAt(page, "buy", BASE - 200).dblclick();
  await pollSaved(() => writesTo(api, "place").length).toBe(2);
  expect(writesTo(api, "place").at(-1)?.body).toMatchObject({ side: "buy", price: BASE - 200, quantity: 5 });

  await pickGlobalDensity(page, "ultra");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(() => rowHeight(page)).toBe(18);
  await expect.poll(() => rowFontSize(page)).toBe(12);

  await pickGlobalDensity(page, "normal");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(24);
  await expect.poll(() => rowFontSize(page)).toBe(13);

  await pickGlobalDensity(page, "spacious");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(28);
  await expect.poll(() => rowFontSize(page)).toBe(14);

  await pickGlobalDensity(page, "relaxed");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "relaxed");
  await expect.poll(() => rowHeight(page)).toBe(30);
  await expect.poll(() => rowFontSize(page)).toBe(14);

  await pickGlobalDensity(page, "max");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "max");
  await expect.poll(() => rowHeight(page)).toBe(32);
  await expect.poll(() => rowFontSize(page)).toBe(14);
  await cellAt(page, "buy", BASE - 300).dblclick();
  await pollSaved(() => writesTo(api, "place").length).toBe(3);
  expect(writesTo(api, "place").at(-1)?.body).toMatchObject({ side: "buy", price: BASE - 300, quantity: 5 });
});

test("호가 간격을 따로 고정하면 목록 밀도를 바꿔도 유지되고 판 번호가 있는 보통 값도 그대로 지킨다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  scenario.documents.saveUiState({
    ...scenario.documents.uiState(),
    orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "normal" },
  });
  await openOrderWindow(page, scenario);

  await expect(win(page)).toHaveAttribute("data-ladder-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(24);
  await expect.poll(() => rowFontSize(page)).toBe(13);

  await pickGlobalDensity(page, "micro");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(24);
  await expect.poll(() => rowFontSize(page)).toBe(13);

  await page.getByTestId("order-settings-button").click();
  const pop = page.getByTestId("order-settings");
  await pickLadderSpacing(pop, "auto");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(() => rowHeight(page)).toBe(16);
  await expect.poll(() => rowFontSize(page)).toBe(11);
  await pickLadderSpacing(pop, "relaxed");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "relaxed");
  await expect.poll(() => rowHeight(page)).toBe(30);
  await expect.poll(() => rowFontSize(page)).toBe(14);
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as Record<string, unknown>)["orderSettings"]).toMatchObject({ version: ORDER_SETTINGS_VERSION, ladderDensity: "relaxed" });
  await page.keyboard.press("Escape");

  await pickGlobalDensity(page, "max");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "relaxed");
  await expect.poll(() => rowHeight(page)).toBe(30);
  await expect.poll(() => rowFontSize(page)).toBe(14);
});

test("판 번호 없이 저장된 옛 처음 값 보통은 한 번 목록 밀도 따름으로 읽고 시스템 설정에서 고정하면 판 번호와 함께 저장한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  scenario.documents.saveUiState({
    ...scenario.documents.uiState(),
    orderSettings: { amountPresets: [100, 500, 1_000, 5_000], ladderDensity: "normal", rate: true },
  });
  await openOrderWindow(page, scenario);

  await expect(win(page)).toHaveAttribute("data-ladder-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(21);

  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  const ladder = dialog(page).getByTestId("density-ladder");
  await expect(ladder).toContainText("밀도 따름");
  await expect(ladder.getByRole("button", { name: "따로 정하기", exact: true })).toBeVisible();
  await expect(dialog(page).getByTestId("screen-specimen").getByTestId("specimen-ladder-frame")).toHaveAttribute("data-ladder-density", "compact");

  await dialog(page).getByRole("slider", { name: "목록 밀도", exact: true }).fill(String(densityStep("micro")));
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(() => rowHeight(page)).toBe(16);
  await expect(dialog(page).getByTestId("screen-specimen").getByTestId("specimen-ladder-frame")).toHaveAttribute("data-ladder-density", "micro");

  await ladder.getByRole("button", { name: "따로 정하기", exact: true }).click();
  await ladder.getByRole("slider", { name: "호가 간격 단계", exact: true }).fill(String(densityStep("normal")));
  await expect(win(page)).toHaveAttribute("data-ladder-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(24);
  await expect(ladder.getByRole("slider", { name: "호가 간격 단계", exact: true })).toHaveAttribute("aria-valuetext", "보통 · 24px 줄 · 글자 13px");
  await expect(dialog(page).getByTestId("screen-specimen").getByTestId("specimen-ladder-frame")).toHaveAttribute("data-ladder-density", "normal");
  await pollSaved(() => (scenario.publicMode.documents.body("settings", "main") as Record<string, unknown>)["orderSettings"]).toMatchObject({ version: ORDER_SETTINGS_VERSION, ladderDensity: "normal" });
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(win(page)).toHaveAttribute("data-ladder-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(24);
});

test("목록 밀도를 따르는 호가주문창은 자유 배치에서 전역 목록 밀도가 바뀔 때 푼 값의 최소 크기를 따른다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: askAtLastSnapshot() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: null, kind: "order", venue: "krx" },
  ];
  const canvas = { rects: { "cell-0": { x: 0.7, y: 0, w: 0.3, h: 0.3 }, order: { x: 0.01, y: 0.01, w: 0.05, h: 0.05 } }, order: ["cell-0", "order"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({
    ...scenario.documents.uiState(),
    placementMode: "canvas",
    orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "auto", rate: true },
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "compact");

  const orderFrame = page.locator('[data-canvas-window="order"]');
  const frameSize = async () => {
    const box = (await orderFrame.boundingBox())!;
    return { w: Math.round(box.width), h: Math.round(box.height) };
  };
  await expect.poll(frameSize).toEqual({ w: 280, h: 388 });

  await pickGlobalDensity(page, "micro");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(frameSize).toEqual({ w: 280, h: 348 });

  await pickGlobalDensity(page, "ultra");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(frameSize).toEqual({ w: 280, h: 388 });

  await pickGlobalDensity(page, "max");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "max");
  await expect.poll(frameSize).toEqual({ w: 280, h: 388 });
});

async function applyDensity(page: Page, density: Density) {
  await page.evaluate(
    ([key, value]) => {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
    },
    [DENSITY_STORAGE_KEY, density] as const,
  );
  await expect(page.locator("html")).toHaveAttribute("data-density", density);
}

const heightOf = (locator: Locator) => locator.evaluate((el) => Math.round(el.getBoundingClientRect().height));

test("직결 주문창의 주문 요약 바는 밀도를 바꿔도 잘리지 않는다(F4)", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const odWin = page.locator(".od").first();
  await expect(odWin).toBeVisible();
  await odWin.locator(".od-gear").click();
  const odPop = page.locator(".od-settings-pop");
  await expect(odPop).toBeVisible();
  await pickLadderSpacing(odPop, "micro");
  await page.keyboard.press("Escape");
  await expect(odPop).toHaveCount(0);
  await applyDensity(page, "max");
  await expect(odWin).toHaveAttribute("data-ladder-density", "micro");
  await expect(page.locator("html")).toHaveAttribute("data-density", "max");
  const summaryH = await heightOf(odWin.locator(".od-summary"));
  const kvH = await heightOf(odWin.locator(".od-kv").first());
  expect(summaryH).toBeGreaterThanOrEqual(kvH);
  const footerH = await heightOf(odWin.locator(".mw-footer"));
  const clockH = await heightOf(odWin.locator(".mw-strip-clock"));
  expect(footerH).toBeGreaterThanOrEqual(clockH + 3);
  const statusH = await heightOf(odWin.locator(".mw-status-slot"));
  expect(statusH).toBeGreaterThanOrEqual(24);
  const accountH = await heightOf(odWin.locator(".od-account"));
  const tabH = await heightOf(odWin.locator(".od-tab").first());
  expect(accountH).toBeGreaterThanOrEqual(tabH + 1);
  const colheadInnerH = await odWin.locator(".od-colhead").evaluate((el) => el.clientHeight);
  const explorerH = await heightOf(odWin.locator(".od-colhead-explorer"));
  expect(colheadInnerH).toBeGreaterThanOrEqual(explorerH);
  await applyDensity(page, "micro");
  const microColheadInnerH = await odWin.locator(".od-colhead").evaluate((el) => el.clientHeight);
  const microExplorerH = await heightOf(odWin.locator(".od-colhead-explorer"));
  expect(microColheadInnerH).toBeGreaterThanOrEqual(microExplorerH);
  expect(await heightOf(odWin.locator(".od-total").first())).toBeGreaterThanOrEqual(24);
  expect(await heightOf(odWin.locator(".od-qty .od-preset").first())).toBeGreaterThanOrEqual(24);
  expect(await heightOf(odWin.locator(".od-qty .od-preset-cycle, .od-qty .ui-seg-item").locator("visible=true").first())).toBeGreaterThanOrEqual(24);
});

