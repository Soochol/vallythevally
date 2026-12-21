import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { cell, expect, pollSaved } from "./harness";
import { accountData, cellAt, CODE, openOrder, openOrderWindow, ordersOn, otherAccount, SECOND_ACCOUNT, snapshot, status, test, tradingApi, win } from "./order-window";
import { accountMenuButton } from "./system-menu";

const PRICE_72 = 72_000;

const CASH_HOLDING: TradingHolding = {
  code: CODE,
  name: "삼성전자",
  quantity: 120,
  sellableQuantity: 120,
  averagePrice: 69_800,
  currentPrice: PRICE_72,
  evaluationProfit: 264_000,
  profitRateCenti: 315,
};

const CREDIT_HOLDING = {
  code: CODE,
  name: "삼성전자",
  quantity: 80,
  sellableQuantity: 80,
  averagePrice: 72_063,
  currentPrice: PRICE_72,
  evaluationProfit: -5_040,
  profitRateCenti: -9,
  loanDate: "20261201",
};

const MARGIN_ORDERABLE = {
  cashAmount: 8_596_000,
  cashQuantity: 119,
  marginAmount: 21_495_000,
  marginQuantity: 298,
  deposit: 12_340_000,
  unpaid: 0,
  stockRate: 40,
  accountRate: 40,
  appliedRate: 40,
};

const captureDir = (): string | null => {
  const dir = process.env.VALLY_CAPTURE_1887_DIR?.trim();
  return dir ? dir : null;
};

async function saveShot(page: Page, name: string, targets: readonly Locator[]): Promise<void> {
  const dir = captureDir();
  if (dir === null) return;
  mkdirSync(dir, { recursive: true });
  const boxes = (await Promise.all(targets.map((target) => target.boundingBox()))).filter((box): box is NonNullable<typeof box> => box !== null);
  if (boxes.length === 0) return;
  const viewport = page.viewportSize() ?? { width: 1440, height: 1500 };
  const pad = 12;
  const left = Math.max(0, Math.floor(Math.min(...boxes.map((box) => box.x)) - pad));
  const top = Math.max(0, Math.floor(Math.min(...boxes.map((box) => box.y)) - pad));
  const right = Math.min(viewport.width, Math.ceil(Math.max(...boxes.map((box) => box.x + box.width)) + pad));
  const bottom = Math.min(viewport.height, Math.ceil(Math.max(...boxes.map((box) => box.y + box.height)) + pad));
  await page.screenshot({
    path: path.join(dir, name),
    clip: { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) },
  });
}

async function openFunds(page: Page): Promise<Locator> {
  await page.getByTestId("summary-buyable").click();
  const panel = page.getByTestId("funds-panel");
  await expect(panel).toBeVisible();
  return panel;
}

async function expectFundsSections(panel: Locator): Promise<void> {
  await expect(panel.getByTestId("funds-cash")).toContainText("현금");
  await expect(panel.getByTestId("funds-cash")).toContainText("미수 없음");
  await expect(panel.getByTestId("funds-cash-amount")).toHaveText("8,596,000원");
  await expect(panel.getByTestId("funds-cash_margin")).toContainText("현금+미수");
  await expect(panel.getByTestId("funds-cash_margin")).toContainText("미수 가능 · 계좌 40%");
  await expect(panel.getByTestId("funds-cash_margin-amount")).toHaveText("21,495,000원");
  await expect(panel.getByTestId("funds-credit")).toContainText("신용");
  await expect(panel.getByTestId("funds-credit")).toContainText("보증금 45%");
  await expect(panel.getByTestId("funds-credit-amount")).toHaveText("42,500,000원");
  await expect(panel).not.toContainText("미수 막기");
  await expect(panel).not.toContainText("미수 허용");
  await expect(panel.getByTestId("funds-no-margin")).toContainText("미수 없이 살 수 있는 금액");
  await expect(panel.getByTestId("funds-no-margin")).toContainText("8,596,000원");
  await expect(panel.getByTestId("funds-deposit-today")).toContainText("12,340,000원");
  await expect(panel.getByTestId("funds-deposit-next")).toContainText("11,200,000원");
  await expect(panel.getByTestId("funds-deposit-settled")).toContainText("9,800,000원");
  await expect(panel.getByTestId("funds-withdrawable")).toContainText("8,596,000원");
  await expect(panel.getByTestId("funds-asset")).toContainText("26,740,000원");
  await expect(panel.getByTestId("funds-evaluation")).toContainText("14,400,000원");
  await expect(panel.getByTestId("funds-profit")).toContainText("+258,960원");
  await expect(panel.getByTestId("funds-loan")).toContainText("5,765,040원");
  await expect(panel.getByTestId("funds-loan")).toContainText("172.50%");
}

test("자금 팝오버는 현금·현금+미수·신용 카드와 미수 없는 금액 및 기존 예수금·출금·자산·융자 섹션을 다크·라이트 테마에서 모두 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.quotePrice = PRICE_72;
  api.holdings = [CASH_HOLDING];
  api.creditHoldings = [CREDIT_HOLDING];
  api.orderable = MARGIN_ORDERABLE;
  api.creditOrderable = { depositRate: 45, amount: 42_500_000, quantity: 590 };
  api.balanceTotals = { totalPurchase: 14_141_040, totalEvaluation: 14_400_000, totalProfit: 258_960, asset: 26_740_000 };
  api.funds = { d1: 11_200_000, d2: 9_800_000, withdrawable: 8_596_000, loan: 5_765_040, collateralRate: "172.50" };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, snapshot(PRICE_72));

  await win(page).evaluate((order) => {
    const box = order.closest<HTMLElement>(".dock-window-host");
    if (!box) return;
    box.style.flex = "none";
    box.style.width = "480px";
    box.style.height = "720px";
  });

  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const darkPanel = await openFunds(page);
  await expectFundsSections(darkPanel);
  await saveShot(page, "funds-dark.png", [win(page), darkPanel]);

  await darkPanel.getByTestId("funds-credit").click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(darkPanel.getByTestId("funds-credit")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("order-funding")).toHaveText("신용");
  await darkPanel.getByTestId("funds-cash").click();
  await expect(darkPanel.getByTestId("funds-cash")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(darkPanel).toHaveCount(0);

  await accountMenuButton(page).click();
  const accountMenu = page.getByRole("menu", { name: "계정 메뉴" });
  await accountMenu.getByRole("menuitemradio", { name: "화이트" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Escape");
  await expect(accountMenu).toHaveCount(0);

  const lightPanel = await openFunds(page);
  await expectFundsSections(lightPanel);
  await saveShot(page, "funds-light.png", [win(page), lightPanel]);
});

test("비율 매수 기준은 주문 구분이 정한다. 현금은 119주, 현금+미수는 298주이고 현금에서 한도를 넘는 직접 입력은 막혀 현금+미수로 바꾸면 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.quotePrice = PRICE_72;
  api.orderable = MARGIN_ORDERABLE;
  await openOrderWindow(page, scenario, false, "krx", undefined, false, snapshot(PRICE_72));

  await page.getByTestId("order-settings-button").click();
  const settingsPop = page.getByTestId("order-settings");
  await expect(settingsPop.getByRole("switch", { name: "비율 매수에 미수 포함" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const qtyInput = page.getByRole("textbox", { name: "수량", exact: true });
  const row = page.getByTestId("order-quantity-row");
  await row.getByRole("group", { name: "프리셋 기준" }).getByRole("button", { name: "매수", exact: true }).click();
  const fullButton = row.getByRole("group", { name: "매수 비율 프리셋" }).getByRole("button", { name: "전량", exact: true });

  await fullButton.click();
  await expect(qtyInput).toHaveValue("119");

  await qtyInput.fill("200");
  await cellAt(page, "buy", PRICE_72).dblclick();
  await expect(status(page)).toContainText("현금 한도 8,596,000원을 넘습니다");
  expect(api.kiwoomOrders).toHaveLength(0);
  await status(page).getByRole("button", { name: "현금+미수로 바꾸기" }).click();
  await expect(page.getByTestId("order-funding")).toHaveText("현금+미수");

  await cellAt(page, "buy", PRICE_72).dblclick();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({
    apiId: "kt10000",
    path: "/api/dostk/ordr",
    body: { stk_cd: CODE, ord_qty: "200", ord_uv: String(PRICE_72) },
  });

  await fullButton.click();
  await expect(qtyInput).toHaveValue("298");
});

test("현금과 신용 전환은 보유·한도·주문 TR만 바꾸고 창 높이와 칩 스타일을 유지하며 미체결은 신용 매수 글자로만 구분한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [
    openOrder("0000101", "buy", 71_900, 10, true),
    openOrder("0000102", "buy", 71_800, 5, false),
  ]);
  api.quotePrice = PRICE_72;
  api.holdings = [CASH_HOLDING];
  api.creditHoldings = [CREDIT_HOLDING];
  api.orderable = MARGIN_ORDERABLE;
  api.creditOrderable = { depositRate: 45, amount: 42_500_000, quantity: 590 };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, snapshot(PRICE_72));

  await win(page).evaluate((order) => {
    const box = order.closest<HTMLElement>(".dock-window-host");
    if (!box) return;
    box.style.flex = "none";
    box.style.width = "480px";
    box.style.height = "680px";
  });

  await expect(page.getByTestId("order-funding")).toHaveText("현금");
  await expect(page.getByTestId("summary-buyable")).toContainText("8,596,000원");
  await expect(page.getByTestId("summary-quantity")).toContainText("120");
  await expect(page.getByTestId("summary-average")).toContainText("69,800");
  await expect(page.getByTestId("summary-profit")).toContainText("+264,000원");

  const cashWinBox = (await win(page).boundingBox())!;
  const cashSummaryBox = (await page.getByTestId("order-summary").boundingBox())!;
  const chipStyleOf = () => page.getByTestId("summary-buyable").evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      animating: el.getAnimations().length > 0,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      color: style.color,
      boxShadow: style.boxShadow,
    };
  });
  await expect.poll(async () => (await chipStyleOf()).animating).toBe(false);
  const cashChipStyle = await chipStyleOf();

  await page.getByTestId("account-tab-open").click();
  const openRows = page.getByTestId("account-open-order");
  await expect(openRows).toHaveCount(2);
  await expect(openRows.nth(0).locator(".od-side")).toHaveText("신용 매수");
  await expect(openRows.nth(1).locator(".od-side")).toHaveText("매수");
  await expect(openRows.nth(0).locator(".od-name")).toHaveText("삼성전자");
  const nameCell = openRows.nth(0).locator(".od-name");
  expect(await nameCell.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect((await nameCell.boundingBox())!.width).toBeGreaterThanOrEqual(40);
  await saveShot(page, "order-cash.png", [win(page)]);
  await page.keyboard.press("Escape");

  const panel = await openFunds(page);
  await panel.getByTestId("funds-credit").click();
  await page.keyboard.press("Escape");

  await expect(page.getByTestId("order-funding")).toHaveText("신용");
  await expect(page.getByTestId("summary-buyable")).toContainText("42,500,000원");
  await expect(page.getByTestId("summary-quantity")).toContainText("80");
  await expect(page.getByTestId("summary-average")).toContainText("72,063");
  await expect(page.getByTestId("summary-profit")).toContainText("5,040원");

  const creditWinBox = (await win(page).boundingBox())!;
  const creditSummaryBox = (await page.getByTestId("order-summary").boundingBox())!;
  expect(Math.round(creditWinBox.height)).toBe(Math.round(cashWinBox.height));
  expect(Math.round(creditSummaryBox.height)).toBe(Math.round(cashSummaryBox.height));
  await page.mouse.move(0, 0);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await expect.poll(chipStyleOf).toEqual(cashChipStyle);
  expect(await win(page).evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  await saveShot(page, "order-credit.png", [win(page)]);

  await cellAt(page, "buy", PRICE_72).dblclick();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({
    apiId: "kt10006",
    path: "/api/dostk/crdordr",
    body: { stk_cd: CODE, ord_qty: "10", ord_uv: String(PRICE_72) },
  });

  await cellAt(page, "sell", PRICE_72 + 100).dblclick();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(2);
  expect(api.kiwoomOrders[1]).toMatchObject({
    apiId: "kt10007",
    path: "/api/dostk/crdordr",
    body: { stk_cd: CODE, ord_qty: "10", ord_uv: String(PRICE_72 + 100), crd_deal_tp: "33", crd_loan_dt: "20261201" },
  });

  const panelBack = await openFunds(page);
  await panelBack.getByTestId("funds-cash").click();
  await page.keyboard.press("Escape");

  await expect(page.getByTestId("order-funding")).toHaveText("현금");
  await expect(page.getByTestId("summary-buyable")).toContainText("8,596,000원");
  await expect(page.getByTestId("summary-quantity")).toContainText("120");

  await cellAt(page, "buy", PRICE_72).dblclick();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(3);
  expect(api.kiwoomOrders[2]).toMatchObject({ apiId: "kt10000", path: "/api/dostk/ordr" });

  await cellAt(page, "sell", PRICE_72 + 100).dblclick();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(4);
  expect(api.kiwoomOrders[3]).toMatchObject({ apiId: "kt10001", path: "/api/dostk/ordr" });
});

test("미체결 취소는 선택된 현금·신용과 무관하게 원주문 구분에 맞는 TR을 보내고 거절 시 사유를 보이며 추가 취소를 보내지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [
    openOrder("0000201", "buy", 70_000, 10, true),
    openOrder("0000202", "buy", 69_900, 5, false),
    openOrder("0000203", "buy", 69_800, 3, true),
  ]);
  await openOrderWindow(page, scenario);

  await expect(page.getByTestId("order-funding")).toHaveText("현금");
  await page.getByTestId("account-tab-open").click();
  const rows = page.getByTestId("account-open-order");
  await expect(rows).toHaveCount(3);
  await rows.nth(0).getByRole("button", { name: "취소" }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({
    apiId: "kt10009",
    path: "/api/dostk/crdordr",
    body: { orig_ord_no: "0000201" },
  });
  await page.keyboard.press("Escape");

  const panel = await openFunds(page);
  await panel.getByTestId("funds-credit").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("order-funding")).toHaveText("신용");

  await page.getByTestId("account-tab-open").click();
  await rows.nth(1).getByRole("button", { name: "취소" }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(2);
  expect(api.kiwoomOrders[1]).toMatchObject({
    apiId: "kt10003",
    path: "/api/dostk/ordr",
    body: { orig_ord_no: "0000202" },
  });

  api.cancelFailure = { returnCode: 20, returnMsg: "[2000](503999:취소할 수 없는 주문입니다)" };
  await rows.nth(2).getByRole("button", { name: "취소" }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(3);
  expect(api.kiwoomOrders[2]).toMatchObject({
    apiId: "kt10009",
    path: "/api/dostk/crdordr",
    body: { orig_ord_no: "0000203" },
  });
  await expect(status(page)).toContainText("거절 · 취소할 수 없는 주문입니다");
  expect(api.kiwoomOrders).toHaveLength(3);
});

test("신용 불가 종목은 불가 종목 표시 후 신용 매수를 사유와 함께 차단하고 주문을 보내지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.creditOrderable = { eligible: false, eligibleText: "< 신용융자 불가 >" };
  await openOrderWindow(page, scenario);

  const panel = await openFunds(page);
  await expect(panel.getByTestId("funds-credit")).toContainText("불가 종목");
  await expect(panel.getByTestId("funds-credit-amount")).toHaveText("0원");
  await panel.getByTestId("funds-credit").click();
  await page.keyboard.press("Escape");

  await expect(page.getByTestId("order-funding")).toHaveText("신용");
  await cellAt(page, "buy", 70_000).dblclick();
  await expect(status(page)).toContainText("신용융자 불가");
  expect(api.kiwoomOrders).toHaveLength(0);
});

test("신용계좌가 아니면 신용 카드에만 그 사실을 적고 현금 매수는 정상 접수된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.creditOrderable = { failure: { returnCode: 2, returnMsg: "[2000](503721:신용계좌 전용 조회입니다)" } };
  await openOrderWindow(page, scenario);

  const panel = await openFunds(page);
  await expect(panel.getByTestId("funds-credit")).toBeDisabled();
  await expect(panel.getByTestId("funds-credit")).toContainText("신용계좌 아님");
  await expect(panel.getByTestId("funds-credit-reason")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await cellAt(page, "buy", 70_000).dblclick();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10000", path: "/api/dostk/ordr" });
  await expect(status(page)).toContainText("접수 · 매수 10 · 70,000원");
});

test("신용 한도 조회가 다른 사유로 실패하면 신용 카드에 조회 실패를 적고 아래에 사유를 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.creditOrderable = { failure: { returnCode: 20, returnMsg: "[2000](503999:신용 한도를 확인할 수 없습니다)" } };
  await openOrderWindow(page, scenario);

  const panel = await openFunds(page);
  await expect(panel.getByTestId("funds-credit")).toBeDisabled();
  await expect(panel.getByTestId("funds-credit")).toContainText("조회 실패");
  await expect(panel.getByTestId("funds-credit-reason")).toContainText("신용 한도를 확인할 수 없습니다");
});

test("선택한 신용 구분은 종목 전환과 새로고침 뒤에도 유지되고 다른 계좌는 현금 기본값이며 돌아오면 신용을 복원한다", async ({ page, scenario }) => {
  ordersOn(scenario, [otherAccount()], "01", "계좌 A");
  const api = tradingApi(scenario);
  api.accounts[SECOND_ACCOUNT] = accountData({
    holdings: [CASH_HOLDING],
    creditHoldings: [CREDIT_HOLDING],
    orderable: { cashAmount: 10_000_000, cashQuantity: 140 },
    creditOrderable: { depositRate: 45, amount: 20_000_000, quantity: 280 },
  });
  await openOrderWindow(page, scenario, true);
  await page.setViewportSize({ width: 1440, height: 1800 });

  const accountButton = page.locator('button[data-testid="account-label"]');
  await expect(accountButton).toHaveText("계좌 A · ****-**01");
  await expect(page.getByTestId("order-funding")).toHaveText("현금");

  const panel = await openFunds(page);
  await panel.getByTestId("funds-credit").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("order-funding")).toHaveText("신용");

  await cell(page, 2).click();
  await expect(win(page)).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByTestId("order-funding")).toHaveText("신용");

  await page.reload();
  await expect(win(page)).toBeVisible();
  await expect(page.getByTestId("order-funding")).toHaveText("신용");

  await accountButton.click();
  await page.getByTestId("account-option").nth(1).click();
  await expect(accountButton).toHaveText("위탁 2 · ****-**05");
  await expect(page.getByTestId("order-funding")).toHaveText("현금");

  await accountButton.click();
  await page.getByTestId("account-option").nth(0).click();
  await expect(accountButton).toHaveText("계좌 A · ****-**01");
  await expect(page.getByTestId("order-funding")).toHaveText("신용");
});

test("매수 가능 단추의 현금+미수는 신용과 같은 모양의 노란 배경 뱃지이고 현금은 배경이 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.orderable = MARGIN_ORDERABLE;
  api.creditOrderable = { depositRate: 45, amount: 42_500_000, quantity: 590 };
  await openOrderWindow(page, scenario);
  await win(page).evaluate((order) => { (order as HTMLElement).style.width = "480px"; });
  const tag = page.getByTestId("order-funding");
  const panel = await openFunds(page);
  const badgeOf = async (key: "cash" | "cash_margin" | "credit") => {
    await panel.getByTestId(`funds-${key}`).click();
    await expect(tag).toHaveAttribute("data-funding", key);
    return tag.evaluate((element) => {
      const { backgroundColor, color, padding, borderRadius, fontSize, fontWeight, lineHeight } = getComputedStyle(element);
      return { backgroundColor, color, shape: { padding, borderRadius, fontSize, fontWeight, lineHeight } };
    });
  };
  const cash = await badgeOf("cash");
  const margin = await badgeOf("cash_margin");
  const credit = await badgeOf("credit");
  expect(cash.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(margin.shape).toEqual(credit.shape);
  expect(margin.backgroundColor).toBe("rgba(235, 196, 112, 0.14)");
  expect(margin.color).toBe("rgb(235, 196, 112)");
  expect(credit.backgroundColor).not.toBe(margin.backgroundColor);
});
