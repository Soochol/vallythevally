import type { Locator, Page } from "@playwright/test";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { DEFAULT_ORDER_SETTINGS } from "../src/layout/windows/orderSettings";
import { type Scenario, canvasWindow, expect } from "./harness";
import { BASE, CODE, openOrderWindow, orderConnected, ordersOn, otherAccount, test, tradingApi } from "./order-window";
import { headSymbol } from "./window-grab";

const HYNIX = "000660";
const LONG_ALIAS = "가".repeat(20);
const KINDS = ["open", "holdings", "fills"] as const;

const samsung: TradingHolding = { code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 120, averagePrice: 70_040, currentPrice: BASE, evaluationProfit: -4_800, profitRateCenti: -57 };
const hynix: TradingHolding = { code: HYNIX, name: "SK하이닉스", quantity: 10, sellableQuantity: 10, averagePrice: 180_000, currentPrice: 180_000, evaluationProfit: 0, profitRateCenti: 0 };

const tab = (page: Page, kind: (typeof KINDS)[number]): Locator => page.getByTestId(`account-tab-${kind}`);
const label = (page: Page): Locator => page.getByTestId("account-label");
const shows = (locator: Locator, text: string): Promise<void> => expect(locator).toHaveText(text, { useInnerText: true });

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const boxOf = async (locator: Locator): Promise<Box> => (await locator.boundingBox())!;
const centerY = (box: Box): number => box.y + box.height / 2;

interface Shown {
  readonly others?: boolean;
  readonly longAlias?: boolean;
  readonly credit?: boolean;
  readonly rateOff?: boolean;
}

async function openBand(page: Page, scenario: Scenario, width: number, { others = false, longAlias = false, credit = false, rateOff = false }: Shown = {}): Promise<void> {
  ordersOn(scenario, others ? [otherAccount()] : [], "01", longAlias ? LONG_ALIAS : undefined);
  if (rateOff) scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, rate: false } });
  const api = tradingApi(scenario);
  api.funding = credit ? "credit" : "cash";
  api.holdings = [samsung, hynix];
  api.creditHoldings = [samsung, hynix];
  api.balanceTotals = { totalPurchase: 120_000_000, totalEvaluation: 0, totalProfit: 12_345_678 };
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true, marginRate: 20 } });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, width);
  await canvasWindow(page, "order").evaluate((element, size) => {
    element.style.width = `${size}px`;
  }, width);
  await expect(page.getByTestId("order-funding")).toHaveText(credit ? "신용" : "현금");
  await expect(tab(page, "holdings")).toContainText("2");
}

const HEAD = '[data-window-header="order"]';
const HEAD_PX = 40;
const SUMMARY_PX = 24;
const ROWS = [HEAD, '[data-testid="order-summary"]'] as const;

async function crowdedIn(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluate((row) => {
    const rect = row.getBoundingClientRect();
    const leaves = [...row.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.children.length === 0 || element.matches("button, .win-tag, input"))
      .filter((element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map((element) => ({ name: element.className.toString() || element.tagName, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    const problems: string[] = [];
    for (const { name, box } of leaves) {
      if (box.left < rect.left - 1 || box.right > rect.right + 1) problems.push(`밖으로 나감 ${name}`);
      if (box.top < rect.top - 1 || box.bottom > rect.bottom + 1) problems.push(`위아래로 나감 ${name}`);
    }
    const buttons = [...row.querySelectorAll<HTMLElement>("button")].filter((element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    for (const button of buttons) {
      if (getComputedStyle(button).textOverflow !== "ellipsis" && button.scrollWidth - button.clientWidth > 0) problems.push(`잘림 ${button.dataset.testid ?? button.className}`);
    }
    for (const [index, first] of buttons.entries()) {
      const a = first.getBoundingClientRect();
      for (const second of buttons.slice(index + 1)) {
        const b = second.getBoundingClientRect();
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`겹침 ${first.dataset.testid ?? first.className} ${second.dataset.testid ?? second.className}`);
      }
    }
    return problems;
  });
}

async function expectTwoRows(page: Page): Promise<void> {
  await expect(page.locator(".od-tabs-row")).toHaveCount(0);
  const heights = [HEAD_PX, SUMMARY_PX];
  let bottom = -Infinity;
  for (const [index, selector] of ROWS.entries()) {
    const box = await boxOf(page.locator(selector));
    expect(Math.round(box.height), selector).toBe(heights[index]);
    expect(box.y, selector).toBeGreaterThanOrEqual(bottom - 1);
    bottom = box.y + box.height;
    expect(await crowdedIn(page, selector), selector).toEqual([]);
  }
  const symbol = await boxOf(headSymbol(page, "order"));
  const account = await boxOf(label(page));
  expect(Math.abs(centerY(symbol) - centerY(account))).toBeLessThan(4);
}

test("480px 창은 머리에 종목명·계좌를 보이고 현금 이름표는 숨기며, 아래 줄에 평단·미체결·보유·체결을 모두 보인다", async ({ page, scenario }) => {
  await openBand(page, scenario, 480);
  await expect(headSymbol(page, "order")).toHaveText("삼성전자");
  await expect(page.getByTestId("order-funding")).toBeHidden();
  await expect(page.getByTestId("summary-average")).toBeVisible();
  await shows(tab(page, "open"), "미체결 0");
  await shows(tab(page, "holdings"), "보유 2");
  await shows(tab(page, "fills"), "체결 0");
  await expect(tab(page, "holdings")).toHaveAccessibleName("보유종목 2");
  await expectTwoRows(page);
});

test("400px 창은 탭 이름을 줄이고 신용 이름표·평단·계좌를 보인다", async ({ page, scenario }) => {
  await openBand(page, scenario, 400, { others: true, longAlias: true, credit: true });
  await shows(tab(page, "open"), "미 0");
  await shows(tab(page, "holdings"), "보 2");
  await shows(tab(page, "fills"), "체 0");
  await expect(page.getByTestId("order-funding")).toBeVisible();
  await expect(page.getByTestId("summary-average")).toBeVisible();
  const amount = page.getByTestId("summary-buyable").locator("b");
  expect(await amount.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await expectTwoRows(page);
  expect((await boxOf(label(page))).width).toBeGreaterThan(40);
});

test("320px 창은 평단을 빼고 계좌를 말줄임하며 핵심 값을 유지한다", async ({ page, scenario }) => {
  await openBand(page, scenario, 320, { others: true, longAlias: true, credit: true });
  await expect(page.getByTestId("summary-average")).toBeHidden();
  await expect(headSymbol(page, "order")).toHaveText("삼성전자");
  await expect(page.getByTestId("summary-quantity")).toBeVisible();
  await expect(page.getByTestId("summary-profit")).toBeVisible();
  await expect(page.getByTestId("summary-buyable")).toBeVisible();
  await shows(tab(page, "open"), "미 0");
  await shows(tab(page, "holdings"), "보 2");
  await shows(tab(page, "fills"), "체 0");
  await expectTwoRows(page);
  const ellipsis = await label(page).locator(".od-account-text").evaluate((element) => ({ overflow: element.scrollWidth > element.clientWidth, textOverflow: getComputedStyle(element).textOverflow }));
  expect(ellipsis).toEqual({ overflow: true, textOverflow: "ellipsis" });
});

test("최소 폭 280px에서는 단추가 미·보·체로 줄고 두 줄이 겹치거나 잘리지 않는다", async ({ page, scenario }) => {
  await openBand(page, scenario, 280, { credit: true, rateOff: true });
  await shows(tab(page, "open"), "미 0");
  await shows(tab(page, "holdings"), "보 2");
  await shows(tab(page, "fills"), "체 0");
  await expect(tab(page, "holdings")).toHaveAccessibleName("보유종목 2");
  await expect(headSymbol(page, "order")).toBeVisible();
  await expect(page.getByTestId("summary-quantity")).toBeVisible();
  await expect(page.getByTestId("summary-profit")).toBeVisible();
  await expect(page.getByTestId("summary-buyable")).toBeVisible();
  await expectTwoRows(page);
  expect(await label(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});

test("계좌 단추는 호버하면 배경이 바뀌고 열리면 면 없이 굵은 글자가 된다", async ({ page, scenario }) => {
  await openBand(page, scenario, 480);
  const holdings = tab(page, "holdings");
  await holdings.hover();
  await expect(holdings).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(holdings).toHaveCSS("box-shadow", "none");

  await holdings.click();
  await expect(holdings).toHaveAttribute("aria-expanded", "true");
  await expect(holdings).toHaveCSS("box-shadow", "none");
  await expect(holdings).toHaveCSS("font-weight", "600");
  await page.mouse.move(2, 2);
  await expect(holdings).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

for (const width of [480, 400, 280]) {
  test(`${width}px 창에서 현금·현금+미수·신용을 바꿔 매수 가능 단추 폭이 달라져도 계좌번호는 같은 간격으로 바로 뒤에 붙는다`, async ({ page, scenario }) => {
    await openBand(page, scenario, width, { rateOff: true });
    const api = tradingApi(scenario);
    api.orderable = { cashAmount: 596_000, cashQuantity: 8, marginAmount: 21_495_000, marginQuantity: 298, deposit: 12_340_000, unpaid: 0, stockRate: 40, accountRate: 40, appliedRate: 40 };
    api.creditOrderable = { depositRate: 45, amount: 142_500_000, quantity: 1_979 };
    await page.reload();
    await orderConnected(page);
    const buyable = page.getByTestId("summary-buyable");
    await expect(buyable).toContainText("596,000원");
    await buyable.click();
    const panel = page.getByTestId("funds-panel");
    const gaps: number[] = [];
    const buyableWidths: number[] = [];
    for (const { key, amount } of [{ key: "cash", amount: "596,000원" }, { key: "cash_margin", amount: "21,495,000원" }, { key: "credit", amount: "142,500,000원" }]) {
      await panel.getByTestId(`funds-${key}`).click();
      await expect(buyable).toHaveAttribute("data-funding", key);
      await expect(buyable).toContainText(amount);
      const amountBox = await boxOf(buyable);
      gaps.push((await boxOf(label(page))).x - amountBox.x - amountBox.width);
      buyableWidths.push(amountBox.width);
    }
    expect(buyableWidths[1]).toBeGreaterThan(buyableWidths[0]! + 5);
    expect(gaps[0]).toBeGreaterThanOrEqual(0);
    expect(gaps[1]).toBeCloseTo(gaps[0]!, 0);
    expect(gaps[2]).toBeCloseTo(gaps[0]!, 0);
  });
}
