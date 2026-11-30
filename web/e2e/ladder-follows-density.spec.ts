import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DEFAULT_ORDER_SETTINGS } from "../src/features/order/orderSettings";
import { densityStep, type Density } from "../src/persist/density";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, SETTINGS, askAtLastSnapshot, cellAt, openOrderWindow, ordersOn, pinQuote, tradingApi, win, writesTo } from "./order-window";

test.use({ viewport: { width: 1440, height: 900 } });

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const ladderRows = (page: Page) => win(page).locator(".mw-lr");
const rowHeight = (page: Page) => ladderRows(page).first().evaluate((row) => Math.round(row.getBoundingClientRect().height));
const rowFontSize = (page: Page) => ladderRows(page).first().evaluate((row) => parseFloat(getComputedStyle(row).fontSize));

async function pickGlobalDensity(page: Page, target: Density) {
  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  await dialog(page).getByRole("tab", { name: /^일반/ }).click();
  await dialog(page).getByRole("slider", { name: "목록 밀도", exact: true }).fill(String(densityStep(target)));
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
}

test("시스템 따름 호가주문창은 전역 7단계 목록 밀도와 1:1 연동하고 각 밀도에서 클릭이 맞는 가격에 닿는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);

  await expect(win(page)).toHaveAttribute("data-ladder-density", "compact");
  await expect.poll(() => rowHeight(page)).toBe(20);
  await expect.poll(() => rowFontSize(page)).toBe(13);

  await page.getByLabel("수량", { exact: true }).fill("5");
  await cellAt(page, "buy", BASE - 100).dblclick();
  await pollSaved(() => writesTo(api, "place").length).toBe(1);
  expect(writesTo(api, "place").at(-1)?.body).toMatchObject({ side: "buy", price: BASE - 100, quantity: 5 });

  await pickGlobalDensity(page, "micro");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(() => rowHeight(page)).toBe(14);
  await expect.poll(() => rowFontSize(page)).toBe(11);
  await cellAt(page, "buy", BASE - 200).dblclick();
  await pollSaved(() => writesTo(api, "place").length).toBe(2);
  expect(writesTo(api, "place").at(-1)?.body).toMatchObject({ side: "buy", price: BASE - 200, quantity: 5 });

  await pickGlobalDensity(page, "ultra");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(() => rowHeight(page)).toBe(16);
  await expect.poll(() => rowFontSize(page)).toBe(12);

  await pickGlobalDensity(page, "normal");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "normal");
  await expect.poll(() => rowHeight(page)).toBe(24);
  await expect.poll(() => rowFontSize(page)).toBe(13);

  await pickGlobalDensity(page, "spacious");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(30);
  await expect.poll(() => rowFontSize(page)).toBe(14);

  await pickGlobalDensity(page, "relaxed");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "relaxed");
  await expect.poll(() => rowHeight(page)).toBe(32);
  await expect.poll(() => rowFontSize(page)).toBe(14);

  await pickGlobalDensity(page, "max");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "max");
  await expect.poll(() => rowHeight(page)).toBe(34);
  await expect.poll(() => rowFontSize(page)).toBe(14);
  await cellAt(page, "buy", BASE - 300).dblclick();
  await pollSaved(() => writesTo(api, "place").length).toBe(3);
  expect(writesTo(api, "place").at(-1)?.body).toMatchObject({ side: "buy", price: BASE - 300, quantity: 5 });
});

test("호가 간격을 직접 고르면 목록 밀도를 바꿔도 유지되고 저장된 normal 값도 그대로 지킨다", async ({ page, scenario }) => {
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
  await pop.getByRole("button", { name: "시스템 따름", exact: true }).click();
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(() => rowHeight(page)).toBe(14);
  await expect.poll(() => rowFontSize(page)).toBe(11);
  await pop.getByRole("button", { name: "여유", exact: true }).click();
  await expect(win(page)).toHaveAttribute("data-ladder-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(30);
  await expect.poll(() => rowFontSize(page)).toBe(14);
  await page.keyboard.press("Escape");

  await pickGlobalDensity(page, "max");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "spacious");
  await expect.poll(() => rowHeight(page)).toBe(30);
  await expect.poll(() => rowFontSize(page)).toBe(14);
});

test("시스템 따름 호가주문창은 자유 배치에서 전역 목록 밀도가 바뀔 때 푼 값의 최소 크기를 따른다", async ({ page, scenario }) => {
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
    layoutMode: "canvas",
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
  await expect.poll(frameSize).toEqual({ w: 380, h: 474 });

  await pickGlobalDensity(page, "micro");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "micro");
  await expect.poll(frameSize).toEqual({ w: 332, h: 354 });

  await pickGlobalDensity(page, "ultra");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(frameSize).toEqual({ w: 340, h: 394 });

  await pickGlobalDensity(page, "max");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "max");
  await expect.poll(frameSize).toEqual({ w: 420, h: 554 });
});
