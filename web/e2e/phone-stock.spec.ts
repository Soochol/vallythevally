import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { historyDay, serveMoveReasonHistory, tradingDates } from "./move-reason-data";
import { FUNDAMENTAL_FIGURES } from "./order-window";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE, openPhoneChartMore, pickPhoneSearchResult } from "./phone";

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

test("종목 페이지는 한 줄 머리·하단 5탭·차트 툴바를 그리고 옛 행동 막대와 주문 단추가 없다", async ({ page }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await expect(page.getByTestId("phone-tab-bar")).toBeHidden();
  await expect(page.getByTestId("phone-site-header").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
  await expect(page.getByTestId("phone-stock-action-bar")).toHaveCount(0);
  await shot(page, "2309-stock.png");

  const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
  await expect(tabs.getByRole("tab")).toHaveCount(4);
  const labels = await tabs.getByRole("tab").evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? "").trim()),
  );
  expect(labels).toEqual(["차트", "호가", "수급", "정보"]);

  await expect(page.getByTestId("phone-stock-star")).toBeVisible();
  await expect(page.getByTestId("phone-stock-indicator-btn")).toBeVisible();
  await expect(page.getByTestId("phone-chart-more-tools")).toBeVisible();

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

test("차트 탭은 570px 이상 차트를 그리고 호가 탭은 매도 10단과 매수 10단을 그린다", async ({ page }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const stageBox = (await page.getByTestId("phone-stock-chart-stage").boundingBox())!;
  expect(stageBox.height).toBeGreaterThanOrEqual(570);

  const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
  await tabs.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(page.locator("[data-book-row='ask']")).toHaveCount(10);
  await expect(page.locator("[data-book-row='bid']")).toHaveCount(10);
});

test("하단 탭 전환에서 보이는 탭만 실시간 구독하고 차트 위 밀기는 탭을 바꾸지 않는다", async ({ page, scenario }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  expect(activeFeedCount(scenario, "book")).toBe(0);
  expect(activeFeedCount(scenario, "trades")).toBe(0);

  const chartBox = (await page.getByTestId("phone-stock-chart-stage").boundingBox())!;
  await page.mouse.move(chartBox.x + chartBox.width * 0.8, chartBox.y + chartBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(chartBox.x + chartBox.width * 0.2, chartBox.y + chartBox.height * 0.5, { steps: 6 });
  await page.mouse.up();

  const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
  await expect(tabs.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");

  await tabs.getByRole("tab", { name: "호가", exact: true }).click();
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);
  await pollSaved(() => activeFeedCount(scenario, "trades")).toBe(1);

  await page.getByTestId("phone-book-all-trades").click();
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(0);
  await pollSaved(() => activeFeedCount(scenario, "trades")).toBe(1);

  await tabs.getByRole("tab", { name: "수급", exact: true }).click();
  await pollSaved(() => activeFeedCount(scenario, "trades")).toBe(0);
  expect(activeFeedCount(scenario, "book")).toBe(0);
});

test("가격 알림선 시트가 동작하고 입력칸이 16px 이상이며 새로고침 뒤에도 유지된다", async ({ page }) => {
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const openAlert = async (name: string) => (await openPhoneChartMore(page)).getByRole("menuitem", { name, exact: true }).click();
  await openAlert("가격 알림선");
  const dialog = page.getByRole("dialog", { name: "가격 알림선" });
  await expect(dialog).toBeVisible();

  const input = dialog.getByRole("textbox");
  const inputFontSize = await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(inputFontSize).toBeGreaterThanOrEqual(16);

  await input.fill("75000");
  await dialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-alert-count", "1");

  await openAlert("가격 알림선 (1)");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox").fill("0.4");
  await dialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-alert-count", "2");

  await page.reload();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-alert-count", "2");
  await openAlert("가격 알림선 (2)");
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
  await pickPhoneSearchResult(searchDialog.getByRole("option").filter({ hasText: "000660" }).first());

  await expect(page).toHaveURL(/screen=stock&code=000660/);
  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");
  expect(scenario.documents.layout().windows).toEqual(lockedLayout.windows);

  await page.getByTestId("phone-stock-header").getByRole("button", { name: "종목 검색", exact: true }).click();
  await expect(searchDialog).toBeVisible();
  await searchDialog.getByRole("combobox").fill("005930");
  await pickPhoneSearchResult(searchDialog.getByRole("option").filter({ hasText: "005930" }).first());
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

test("화면이 숨겨진 뒤 5초가 지나면 호가 구독은 0이 되고 복귀하면 호가를 다시 잇는다", async ({ page, scenario }) => {
  await page.clock.install({ time: Date.parse("2026-11-09T10:30:00+09:00") });
  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(5_100);

  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(0);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);
});

test("screen=chart 호환 경로는 종목 차트 탭을 열고 탭 전환 뒤 돌아와도 차트 인스턴스를 유지한다", async ({ page, scenario }) => {
  await page.goto(`/?screen=chart&code=${CODE}`);
  const chart = chartOf(cell(page));
  await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const tabs = page.getByRole("tablist", { name: "종목 하단 메뉴" });
  await expect(tabs.getByRole("tab", { name: "차트", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  await expect(page.getByTestId("phone-stock-action-bar")).toHaveCount(0);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await page.evaluate(() => {
    const target = document.querySelector("[data-bar-count]") as HTMLElement;
    target.dataset.chartKeep = "1";
  });

  await tabs.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(page.getByTestId("phone-book-ladder")).toBeVisible();
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(1);

  await tabs.getByRole("tab", { name: "차트", exact: true }).click();
  await expect(chart).toBeVisible();
  await pollSaved(() => activeFeedCount(scenario, "book")).toBe(0);
  const kept = await page.evaluate(() => (document.querySelector("[data-bar-count]") as HTMLElement | null)?.dataset.chartKeep ?? null);
  expect(kept).toBe("1");
});

test("종목 이름 옆 왜 움직였지 뱃지를 누르면 이유가 열리고 터치 대상 크기를 지킨다", async ({ page, scenario }) => {
  const since = Date.parse("2026-11-09T09:41:00+09:00") / 1000;
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/move-reason`, {
    body: { symbol: CODE, direction: "up", items: [{ since, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "HBM 공급 계약" } }] },
  });
  await page.goto(`/?screen=stock&code=${CODE}&section=chart`);
  const badge = page.getByTestId("phone-stock-header").getByTestId("move-reason-badge");
  await expect(badge).toHaveText("왜 움직였지?");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
  await badge.click();
  await expect(page.getByRole("dialog", { name: "왜 움직였지?" })).toContainText("HBM 공급 계약");
});

async function openReasonCard(page: Page, scenario: Scenario, section: "chart" | "book", count: number): Promise<string[]> {
  const since = Date.parse("2026-11-09T09:41:00+09:00") / 1000;
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/move-reason`, {
    body: { symbol: CODE, direction: "up", items: [{ since, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "HBM 공급 계약" } }] },
  });
  const dates = tradingDates(scenario, CODE, count);
  serveMoveReasonHistory(scenario, dates.map((date) => historyDay(date, "down")));
  await page.goto(`/?screen=stock&code=${CODE}&section=${section}&list=${CODE},000660`);
  await page.getByTestId("phone-stock-header").getByTestId("move-reason-badge").click();
  const card = page.getByTestId("move-reason-card");
  await expect(card.getByTestId("move-reason-day")).toHaveCount(count);
  await expect.poll(() => card.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  return dates;
}

test("휴대폰 카드의 지난 이유는 44px 이상인 줄을 목록 안에서만 스크롤하고 종목을 넘기지 않는다", async ({ page, scenario }) => {
  await openReasonCard(page, scenario, "chart", 12);
  const list = page.getByTestId("move-reason-history");
  const rowHeight = await page.getByTestId("move-reason-day").first().evaluate((element: HTMLElement) => element.offsetHeight);
  expect(rowHeight).toBeGreaterThanOrEqual(44);
  expect(await list.evaluate((element: HTMLElement) => element.offsetHeight)).toBe(rowHeight * 5);

  await list.hover();
  await page.mouse.wheel(0, rowHeight * 3);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const box = await list.boundingBox();
  if (!box) throw new Error("목록이 없습니다");
  await page.mouse.move(box.x + box.width - 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 24, { steps: 8 });
  await page.mouse.up();

  await expect(page).toHaveURL(new RegExp(`code=${CODE}`));
  await expect(page.getByTestId("move-reason-card")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await shot(page, "phone-move-reason-history.png");
});

for (const section of ["chart", "book"] as const) {
  test(`휴대폰에서 지난 날짜를 누르면 차트 구역에서 그날을 본다: ${section}`, async ({ page, scenario }) => {
    const dates = await openReasonCard(page, scenario, section, 8);
    const target = dates[3]!;

    await page.getByTestId("move-reason-day").nth(3).click();

    await expect(page.locator("[data-phone-screen=stock]")).toHaveAttribute("data-section", "chart");
    await expect(page.locator("[data-jump-chip]")).toHaveAttribute("aria-label", new RegExp(target));
    await expect(page.getByTestId("move-reason-card")).toContainText(`${target} 이유`);
    await expect(page.getByTestId("move-reason-day").nth(3)).toHaveAttribute("aria-current", "date");

    await page.getByRole("button", { name: "실시간으로 복귀" }).click();

    await expect(page.locator("[data-jump-chip]")).toHaveCount(0);
    await expect(page.getByTestId("move-reason-card")).toContainText("HBM 공급 계약");
  });
}
