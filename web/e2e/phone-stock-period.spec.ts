import type { OrderBook } from "../src/api/generated/OrderBook";
import { cell, chartOf, chartPeriods, expect, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES } from "./order-window";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

function seedSymbolBook(scenario: Scenario, code: string) {
  const book: OrderBook = {
    symbol: code,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 + 100 * (i + 1), quantity: 100 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, quantity: 120 + i * 10 })),
    totalAskQuantity: 1450,
    totalBidQuantity: 1650,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: book });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
    body: { symbol: code, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
  });
}

test.use(PHONE);

test.beforeEach(({ scenario }) => {
  seedSymbolBook(scenario, "005930");
  seedSymbolBook(scenario, "000660");
});

test("분 칩은 일봉에서 마지막 분봉(5분)으로 가고, 분봉에서 다시 누르면 선택을 열어 새로고침 뒤에도 기억한다", async ({ page }) => {
  await page.goto("/?screen=stock&code=005930");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await expect(page.getByText("길게 누르면 1분, 3분, 30분")).toHaveCount(0);

  const periodBar = page.getByTestId("phone-period-bar").first();
  const barOverflow = await periodBar.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(barOverflow).toBeLessThanOrEqual(0);

  const nav = periodBar.getByRole("navigation", { name: "봉 주기" });
  const chips = nav.locator("button");
  await expect(chips).toHaveCount(6);
  const chipLabels = await chips.evaluateAll((nodes) => nodes.map((n) => (n.textContent ?? "").trim()));
  expect(chipLabels).toEqual(["분", "일", "주", "월", "분기", "년"]);
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  const minuteChip = nav.locator("[data-period-chip='minute']");
  await expect(minuteChip).toHaveAttribute("aria-pressed", "false");

  await minuteChip.click();
  await expect(minuteChip).toHaveAttribute("aria-pressed", "true");
  await expect(minuteChip).toContainText("5분");
  await expect(cell(page)).toHaveAttribute("aria-label", /5분$/);

  await minuteChip.click();
  const menu = page.getByRole("menu", { name: "분봉 주기" });
  await expect(menu).toBeVisible();
  const options = menu.getByRole("menuitemradio");
  await expect(options).toHaveCount(7);
  const optionMetrics = await options.evaluateAll((nodes) =>
    nodes.map((node) => ({
      width: Math.round(node.getBoundingClientRect().width),
      height: Math.round(node.getBoundingClientRect().height),
    })),
  );
  for (const metric of optionMetrics) {
    expect(metric.width).toBeGreaterThanOrEqual(44);
    expect(metric.height).toBeGreaterThanOrEqual(44);
  }

  await menu.locator("[data-minute-option='15m']").click();
  await expect(menu).toHaveCount(0);
  await expect(minuteChip).toContainText("15분");
  await expect(cell(page)).toHaveAttribute("aria-label", /15분$/);

  await nav.locator("[data-period-chip='D']").click();
  await expect(minuteChip).toHaveAttribute("aria-pressed", "false");
  await expect(minuteChip).toHaveText("분");

  await minuteChip.click();
  await expect(minuteChip).toHaveAttribute("aria-pressed", "true");
  await expect(minuteChip).toContainText("15분");

  const overflowAfter = await periodBar.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflowAfter).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const reloadedMinute = page.getByTestId("phone-period-bar").first().locator("[data-period-chip='minute']");
  await expect(reloadedMinute).toHaveAttribute("aria-pressed", "true");
  await expect(reloadedMinute).toContainText("15분");
});

test("폰에서 종목·주기·지표를 바꿔도 PC 작업 영역의 활성 칸과 UiPrefs.lastMinute가 바뀌지 않는다", async ({ page, scenario }) => {
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({
    ...ui,
    lastMinute: "3m",
    revision: ui.revision + 1,
  });

  await page.goto("/?screen=stock&code=000660");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const nav = page.getByTestId("phone-period-bar").first().getByRole("navigation", { name: "봉 주기" });
  const minuteChip = nav.locator("[data-period-chip='minute']");
  await minuteChip.click();
  await minuteChip.click();
  await page.getByRole("menu", { name: "분봉 주기" }).locator("[data-minute-option='30m']").click();
  await expect(minuteChip).toContainText("30분");

  await page.getByTestId("phone-period-bar").first().getByRole("button", { name: "지표", exact: true }).click();
  const indDialog = page.getByRole("dialog", { name: "지표 더하기" });
  await expect(indDialog).toBeVisible();
  await indDialog.getByRole("button", { name: "RSI", exact: false }).click();
  await indDialog.getByRole("button", { name: "지표 닫기", exact: true }).click();

  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopTopbar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  await expect(desktopTopbar).toBeVisible();
  await expect(desktopTopbar.getByRole("group", { name: "봉 주기" })).toHaveCount(0);
  await expect(cell(page)).toHaveAttribute("aria-label", /코스피/);
  await expect(cell(page)).not.toHaveAttribute("aria-label", /SK하이닉스/);
  await expect(cell(page)).toHaveAttribute("aria-label", /일$/);
  const desktopMinute = chartPeriods(page).getByRole("button", { name: "분봉", exact: true });
  await expect(desktopMinute).toHaveText("3분");
  await expect(desktopMinute).toHaveAttribute("aria-pressed", "false");
  await desktopMinute.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 3분$/);
  await expect(desktopMinute).toHaveText("3분");
  expect(scenario.documents.uiState().lastMinute).toBe("3m");
});
