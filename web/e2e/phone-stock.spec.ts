import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES } from "./order-window";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const CODE = "005930";
const SCREENS = path.resolve("../target/ux-screens");

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

function sampleBook(base: number): OrderBook {
  return {
    symbol: CODE,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 100 + i * 20 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 140 + i * 20 })),
    totalAskQuantity: 1900,
    totalBidQuantity: 2300,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function sampleTrades(base: number): TradePrint[] {
  return [
    { time: "10:30:05", price: base + 100, quantity: 200, exchange: "krx" },
    { time: "10:30:02", price: base, quantity: -15, exchange: "krx" },
  ];
}

function activeFeedCount(scenario: Scenario, kind: "book" | "trades"): number {
  const subs = new Set<string>();
  for (const m of scenario.live.messages) {
    if (m.type === "subscribe_feed" && m.kind === kind) subs.add(m.sub);
    else if (m.type === "unsubscribe") subs.delete(m.sub);
  }
  return subs.size;
}

test.use({ ...PHONE, clockStart: "20261109103000" });

test.beforeEach(({ scenario }) => {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: sampleBook(70_000) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 },
  });
  scenario.reply((url) => url.pathname === `/api/etf/stocks/${CODE}`, {
    body: { code: CODE, name: "삼성전자", ma: { ma20: "above", ma60: "above", ma120: "above" }, maAsOf: null, holders: [] },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/investor-days`, {
    body: { symbol: CODE, from: "2026-08-11", to: "2026-11-09", unit: "amount", coverage: { kind: "whole_range" }, source: "kiwoom", skippedDays: [], undatedRows: [], days: [], estimatedDays: [] },
  });
});

test("종목 페이지는 사이트 머리·차트·구획·행동 막대를 그리고 하단 탭 줄과 주문 단추가 없다", async ({ page }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
  await expect(page.getByTestId("phone-open-full-chart")).toBeVisible();
  await shot(page, "2309-stock.png");

  const tabs = page.getByRole("tablist", { name: "종목 구획" });
  await expect(tabs.getByRole("tab")).toHaveCount(5);
  for (const label of ["호가", "체결", "수급", "정보", "커뮤니티"]) {
    await expect(tabs.getByRole("tab", { name: label, exact: true })).toBeVisible();
  }

  const actionBar = page.getByTestId("phone-stock-action-bar");
  await expect(actionBar).toBeVisible();
  for (const label of ["관심", "복기", "가격 알림선"]) {
    await expect(actionBar.getByRole("button", { name: label, exact: true })).toBeVisible();
  }

  const orderButtons = await page.getByRole("button").evaluateAll((nodes) =>
    nodes
      .map((node) => (node.textContent ?? "").trim())
      .filter((text) => /(주문|매수하기|매도하기|바로\s*주문)/.test(text)),
  );
  expect(orderButtons).toEqual([]);

  const domElements = await page.evaluate(() => document.querySelectorAll("*").length);
  expect(domElements).toBeLessThanOrEqual(1500);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("손잡이로 차트 높이를 접힘·기본·크게 3단으로 바꾸고 접힘에서 10단 호가가 보인다", async ({ page }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const stage = page.getByTestId("phone-stock-chart-stage");
  const handle = page.getByTestId("phone-stock-chart-handle");

  await expect(stage).toHaveAttribute("data-chart-height", "default");
  await expect(page.locator("[data-book-row]")).toHaveCount(10);

  await handle.click();
  await expect(stage).toHaveAttribute("data-chart-height", "collapsed");
  await expect(page.locator("[data-book-row]")).toHaveCount(20);

  await handle.click();
  await expect(stage).toHaveAttribute("data-chart-height", "expanded");
  await expect(page.locator("[data-book-row]")).toHaveCount(10);

  await handle.click();
  await expect(stage).toHaveAttribute("data-chart-height", "default");
});

test("구획 전환과 가로 밀기에서 보이는 구획만 실시간 구독하고 차트 위 밀기는 구획을 바꾸지 않는다", async ({ page, scenario }) => {
  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);
  expect(activeFeedCount(scenario, "trades")).toBe(0);

  const chartBox = (await page.getByTestId("phone-stock-chart-stage").boundingBox())!;
  await page.mouse.move(chartBox.x + chartBox.width * 0.8, chartBox.y + chartBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(chartBox.x + chartBox.width * 0.2, chartBox.y + chartBox.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole("tablist", { name: "종목 구획" }).getByRole("tab", { name: "호가", exact: true })).toHaveAttribute("aria-selected", "true");

  const panel = page.getByRole("tabpanel");
  const panelBox = (await panel.boundingBox())!;
  await page.mouse.move(panelBox.x + panelBox.width * 0.8, panelBox.y + panelBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(panelBox.x + panelBox.width * 0.15, panelBox.y + panelBox.height * 0.5, { steps: 6 });
  await page.mouse.up();

  await expect(page.getByRole("tablist", { name: "종목 구획" }).getByRole("tab", { name: "체결", exact: true })).toHaveAttribute("aria-selected", "true");
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(0);
  await pollSaved(() => activeFeedCount(scenario, "trades")).toBe(1);

  await page.getByRole("tablist", { name: "종목 구획" }).getByRole("tab", { name: "수급", exact: true }).click();
  await pollSaved(() => activeFeedCount(scenario, "trades")).toBe(0);
  expect(activeFeedCount(scenario, "book")).toBe(0);
});

test("행동 막대의 관심·가격 알림선 시트가 동작하고 입력칸이 16px 이상이다", async ({ page }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const actionBar = page.getByTestId("phone-stock-action-bar");
  await actionBar.getByRole("button", { name: "가격 알림선", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "가격 알림선" });
  await expect(dialog).toBeVisible();

  const input = dialog.getByRole("textbox");
  const inputFontSize = await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(inputFontSize).toBeGreaterThanOrEqual(16);

  await input.fill("75000");
  await dialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(actionBar.getByRole("button", { name: "알림선 1", exact: true })).toBeVisible();
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-alert-count", "1");

  await actionBar.getByRole("button", { name: "알림선 1", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox").fill("0.4");
  await dialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(actionBar.getByRole("button", { name: "알림선 2", exact: true })).toBeVisible();
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-alert-count", "2");

  await page.reload();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-alert-count", "2");
  await actionBar.getByRole("button", { name: "알림선 2", exact: true }).click();
  await expect(dialog.getByRole("list", { name: "저장된 가격 알림선" })).toContainText("0.4");
  await expect(dialog.getByRole("list", { name: "저장된 가격 알림선" })).toContainText("75,000");
});

test("전역 검색은 PC 레이아웃을 변조하지 않고 홈·종목 허브에서 종목 허브로 이동·갱신한다", async ({ page, scenario }) => {
  const layoutBefore = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layoutBefore,
    revision: layoutBefore.revision + 1,
    windows: layoutBefore.windows.map((w) => (w.kind === "chart" ? { ...w, locked: true } : w)),
  });
  const lockedLayout = scenario.documents.layout();

  await page.goto("/?screen=home");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await page.getByRole("button", { name: "종목 검색" }).first().click();
  const searchDialog = page.getByRole("dialog", { name: "종목 검색" });
  await expect(searchDialog).toBeVisible();
  await searchDialog.getByRole("combobox").fill("000660");
  await searchDialog.getByRole("option").filter({ hasText: "000660" }).first().click();

  await expect(page).toHaveURL(/screen=stock&code=000660/);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");
  expect(scenario.documents.layout().windows).toEqual(lockedLayout.windows);

  await page.getByTestId("phone-stock-header").getByRole("button", { name: /SK하이닉스/ }).click();
  await expect(searchDialog).toBeVisible();
  await searchDialog.getByRole("combobox").fill("005930");
  await searchDialog.getByRole("option").filter({ hasText: "005930" }).first().click();
  await expect(page).toHaveURL(/screen=stock&code=005930/);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
  expect(scenario.documents.layout().windows).toEqual(lockedLayout.windows);
});

test("폰 단축키(KeyI·KeyL·주기)와 정규 딥링크 venue가 폰 고유 상태에만 적용된다", async ({ page, scenario }) => {
  const pcBefore = scenario.documents.layout();
  await page.goto(`/?screen=stock&code=${CODE}&period=5m&venue=krx`);
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 KRX 5분");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await cell(page).focus();
  await page.keyboard.press("KeyI");
  const sheet = page.getByRole("dialog", { name: "지표 더하기", exact: true });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.keyboard.press("KeyL");
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-scale", "log");
  await page.keyboard.press("KeyL");
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-scale", "normal");

  await page.keyboard.press("BracketRight");
  await expect(cell(page)).toHaveAttribute("aria-label", /10분$/);
  expect(scenario.documents.layout().windows).toEqual(pcBefore.windows);
});

test("화면이 숨겨진 뒤 5초가 지나면 호가 구독은 0이 되고 차트 구독은 이어지며 복귀하면 호가를 다시 잇는다", async ({ page, scenario }) => {
  await page.clock.install({ time: Date.parse("2026-11-09T10:30:00+09:00") });
  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);
  await pollSaved(() => scenario.live.subscriptions().length).toBeGreaterThan(0);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(5_100);

  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(0);
  expect(scenario.live.subscriptions().length).toBeGreaterThan(0);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);
  await pollSaved(() => scenario.live.subscriptions().length).toBeGreaterThan(0);
});

test("전체 차트 진입 시 사이트 머리가 숨겨지고 툴바가 열리며 차트 유지·호가 구독 해제·닫기와 뒤로 가기 복귀가 동작한다", async ({ page, scenario }) => {
  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  const chart = chartOf(cell(page));
  await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);

  await page.evaluate(() => {
    const target = document.querySelector("[data-bar-count]") as HTMLElement;
    target.dataset.fullChartKeep = "1";
  });

  await page.getByTestId("phone-open-full-chart").click();
  await expect(page).toHaveURL(new RegExp(`screen=chart&code=${CODE}`));
  await expect(page.getByTestId("phone-site-header")).toHaveCount(0);
  await expect(page.getByTestId("phone-stock-header")).toHaveCount(0);
  await expect(page.getByTestId("phone-stock-action-bar")).toHaveCount(0);

  const fullHead = page.getByTestId("phone-full-chart-head");
  await expect(fullHead).toBeVisible();
  await expect(fullHead.getByTestId("phone-menu-button")).toBeVisible();
  await expect(fullHead.getByTestId("phone-full-chart-symbol")).toContainText("삼성전자");
  await expect(fullHead.getByTestId("phone-full-chart-period")).toBeVisible();
  await expect(fullHead.getByRole("button", { name: "지표", exact: true })).toBeVisible();
  await expect(fullHead.getByRole("button", { name: "그리기", exact: true })).toBeVisible();
  await expect(fullHead.getByRole("button", { name: "전체 차트 닫기", exact: true })).toBeVisible();

  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(0);
  const keptInFull = await page.evaluate(() => (document.querySelector("[data-bar-count]") as HTMLElement | null)?.dataset.fullChartKeep ?? null);
  expect(keptInFull).toBe("1");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await shot(page, "2309-full-chart.png");

  await fullHead.getByRole("button", { name: "전체 차트 닫기", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`screen=stock&code=${CODE}`));
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);
  const keptAfterClose = await page.evaluate(() => (document.querySelector("[data-bar-count]") as HTMLElement | null)?.dataset.fullChartKeep ?? null);
  expect(keptAfterClose).toBe("1");

  await page.getByTestId("phone-open-full-chart").click();
  await expect(page).toHaveURL(new RegExp(`screen=chart&code=${CODE}`));
  await expect(page.getByTestId("phone-full-chart-head")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`screen=stock&code=${CODE}`));
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  const keptAfterBack = await page.evaluate(() => (document.querySelector("[data-bar-count]") as HTMLElement | null)?.dataset.fullChartKeep ?? null);
  expect(keptAfterBack).toBe("1");
});
