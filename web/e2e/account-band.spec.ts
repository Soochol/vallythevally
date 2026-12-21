import type { Locator, Page } from "@playwright/test";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { DEFAULT_ORDER_SETTINGS } from "../src/layout/windows/orderSettings";
import { type Scenario, expect } from "./harness";
import { BASE, CODE, openOrderWindow, ordersOn, otherAccount, test, tradingApi, win } from "./order-window";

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

const sizeWindow = (page: Page, width: number): Promise<void> =>
  win(page).evaluate((element, size) => {
    const window = element as HTMLElement;
    window.style.width = `${size}px`;
  }, width);

interface Shown {
  readonly others?: boolean;
  readonly longAlias?: boolean;
  readonly credit?: boolean;
  readonly rateOff?: boolean;
}

async function openBand(page: Page, scenario: Scenario, { others = false, longAlias = false, credit = false, rateOff = false }: Shown = {}): Promise<void> {
  ordersOn(scenario, others ? [otherAccount()] : [], "01", longAlias ? LONG_ALIAS : undefined);
  if (rateOff) scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, rate: false } });
  const api = tradingApi(scenario);
  api.funding = credit ? "credit" : "cash";
  api.holdings = [samsung, hynix];
  api.creditHoldings = [samsung, hynix];
  api.balanceTotals = { totalPurchase: 120_000_000, totalEvaluation: 0, totalProfit: 12_345_678 };
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true, marginRate: 20 } });
  await openOrderWindow(page, scenario);
  await expect(page.getByTestId("order-funding")).toHaveText(credit ? "신용" : "현금");
  await expect(tab(page, "holdings")).toContainText("2");
}

const TOOLBAR_PX = 28;
const SUMMARY_PX = 24;
const ROWS = [".od-account-bar", '[data-testid="order-summary"]'] as const;

async function crowdedIn(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluate((row) => {
    const rect = row.getBoundingClientRect();
    const leaves = [...row.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.children.length === 0 || element.matches("button, .win-tag, input"))
      .filter((element) => element.getClientRects().length > 0 && !element.closest("[hidden]"))
      .map((element) => ({ name: element.className.toString() || element.tagName, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    const problems: string[] = [];
    for (const { name, box } of leaves) {
      if (box.left < rect.left - 1 || box.right > rect.right + 1) problems.push(`밖으로 나감 ${name}`);
      if (box.top < rect.top - 1 || box.bottom > rect.bottom + 1) problems.push(`위아래로 나감 ${name}`);
    }
    const buttons = [...row.querySelectorAll<HTMLElement>("button")].filter((element) => element.getClientRects().length > 0);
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
  const heights = [TOOLBAR_PX, SUMMARY_PX];
  let bottom = -Infinity;
  for (const [index, selector] of ROWS.entries()) {
    const box = await boxOf(page.locator(selector));
    expect(Math.round(box.height), selector).toBe(heights[index]);
    expect(box.y, selector).toBeGreaterThanOrEqual(bottom - 1);
    bottom = box.y + box.height;
    expect(await crowdedIn(page, selector), selector).toEqual([]);
  }
  const symbol = await boxOf(page.getByTestId("order-symbol-head"));
  const account = await boxOf(label(page));
  expect(Math.abs(centerY(symbol) - centerY(account))).toBeLessThan(4);
}

test("480px 창의 두 줄 머리는 NXT·증거금·자금 이름표·평단·미체결·보유·체결을 모두 보인다", async ({ page, scenario }) => {
  await openBand(page, scenario);
  await sizeWindow(page, 480);
  await expect(page.getByTestId("order-symbol-nxt")).toBeVisible();
  await expect(page.getByTestId("order-symbol-margin")).toBeVisible();
  await expect(page.getByTestId("order-funding")).toBeVisible();
  await expect(page.getByTestId("summary-average")).toBeVisible();
  await shows(tab(page, "open"), "미체결 0");
  await shows(tab(page, "holdings"), "보유 2");
  await shows(tab(page, "fills"), "체결 0");
  await expect(tab(page, "holdings")).toHaveAccessibleName("보유종목 2");
  await expectTwoRows(page);
});

test("400px과 320px에서는 단계별로 탭·자금 이름표·평단·NXT·증거금을 줄이고 계좌 말줄임과 핵심 값을 유지한다", async ({ page, scenario }) => {
  await openBand(page, scenario, { others: true, longAlias: true, credit: true });
  await sizeWindow(page, 400);
  await shows(tab(page, "open"), "미 0");
  await shows(tab(page, "holdings"), "보 2");
  await shows(tab(page, "fills"), "체 0");
  await expect(page.getByTestId("order-funding")).toBeHidden();
  await expect(page.getByTestId("summary-average")).toBeVisible();
  await expect(page.getByTestId("order-symbol-nxt")).toBeVisible();
  await expect(page.getByTestId("order-symbol-margin")).toBeVisible();
  await expectTwoRows(page);
  expect((await boxOf(label(page))).width).toBeGreaterThan(40);

  await sizeWindow(page, 320);
  await expect(page.getByTestId("summary-average")).toBeHidden();
  await expect(page.getByTestId("order-symbol-nxt")).toBeHidden();
  await expect(page.getByTestId("order-symbol-margin")).toBeHidden();
  await expect(page.getByTestId("order-symbol-name")).toBeVisible();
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
  await openBand(page, scenario, { credit: true, rateOff: true });
  await sizeWindow(page, 280);
  await shows(tab(page, "open"), "미 0");
  await shows(tab(page, "holdings"), "보 2");
  await shows(tab(page, "fills"), "체 0");
  await expect(tab(page, "holdings")).toHaveAccessibleName("보유종목 2");
  await expect(page.getByTestId("order-symbol-name")).toBeVisible();
  await expect(page.getByTestId("summary-quantity")).toBeVisible();
  await expect(page.getByTestId("summary-profit")).toBeVisible();
  await expect(page.getByTestId("summary-buyable")).toBeVisible();
  await expectTwoRows(page);
  expect(await label(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});

test("계좌 단추는 호버하면 배경이 바뀌고 열리면 옅은 강조 면과 굵은 글자가 된다", async ({ page, scenario }) => {
  await openBand(page, scenario);
  const holdings = tab(page, "holdings");
  await holdings.hover();
  await expect(holdings).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(holdings).toHaveCSS("box-shadow", "none");
  const hovered = await holdings.evaluate((element) => getComputedStyle(element).backgroundColor);

  await holdings.click();
  await expect(holdings).toHaveAttribute("aria-expanded", "true");
  await expect(holdings).toHaveCSS("box-shadow", "none");
  await expect(holdings).toHaveCSS("font-weight", "600");
  await page.mouse.move(2, 2);
  await expect.poll(() => holdings.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(hovered);
  await expect(holdings).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

for (const { width, funding } of [{ width: 480, funding: "보임" }, { width: 400, funding: "숨김" }, { width: 280, funding: "숨김" }]) {
  test(`${width}px 창에서 현금·현금+미수·신용을 바꿔 매수 가능 단추 폭이 달라져도 계좌번호는 제자리다(구분 이름 ${funding})`, async ({ page, scenario }) => {
    await openBand(page, scenario, { rateOff: true });
    const api = tradingApi(scenario);
    api.orderable = { cashAmount: 596_000, cashQuantity: 8, marginAmount: 21_495_000, marginQuantity: 298, deposit: 12_340_000, unpaid: 0, stockRate: 40, accountRate: 40, appliedRate: 40 };
    api.creditOrderable = { depositRate: 45, amount: 142_500_000, quantity: 1_979 };
    await page.reload();
    await expect(win(page)).toBeVisible();
    await sizeWindow(page, width);
    const buyable = page.getByTestId("summary-buyable");
    await expect(buyable).toContainText("596,000원");
    await buyable.click();
    const panel = page.getByTestId("funds-panel");
    const accounts: Box[] = [];
    const buyableWidths: number[] = [];
    for (const { key, amount } of [{ key: "cash", amount: "596,000원" }, { key: "cash_margin", amount: "21,495,000원" }, { key: "credit", amount: "142,500,000원" }]) {
      await panel.getByTestId(`funds-${key}`).click();
      await expect(buyable).toHaveAttribute("data-funding", key);
      await expect(buyable).toContainText(amount);
      accounts.push(await boxOf(label(page)));
      buyableWidths.push((await boxOf(buyable)).width);
    }
    expect(buyableWidths[1]).toBeGreaterThan(buyableWidths[0]! + 5);
    expect(accounts[1]).toEqual(accounts[0]);
    expect(accounts[2]).toEqual(accounts[0]);
  });
}
