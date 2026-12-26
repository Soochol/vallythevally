import type { OrderBook } from "../src/api/generated/OrderBook";
import { cell, chartOf, expect, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES } from "./order-window";
import { expectNoHorizontalScroll, PHONE, openPhoneChartMore } from "./phone";

function seedSymbol(scenario: Scenario, code: string, basePrice: number) {
  const book: OrderBook = {
    symbol: code,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: basePrice + 100 * (i + 1), quantity: 100 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: basePrice - 100 * i, quantity: 120 + i * 10 })),
    totalAskQuantity: 1450,
    totalBidQuantity: 1650,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: book });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/trades`, {
    body: { symbol: code, venue: "combined", trades: [], skippedRows: 0 },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
    body: { symbol: code, upperLimit: basePrice * 1.3, lowerLimit: basePrice * 0.7, ...FUNDAMENTAL_FIGURES },
  });
}

test.use(PHONE);

test.beforeEach(({ scenario }) => {
  seedSymbol(scenario, "005930", 70_000);
  seedSymbol(scenario, "000660", 210_000);
  seedSymbol(scenario, "035420", 190_000);
});

test("목록 문맥으로 연 종목 허브는 머리 좌우 밀기로 이전·다음 종목을 넘기고 검색 시트가 열리지 않는다", async ({ page }) => {
  await page.goto("/?screen=stock&code=005930&list=005930,000660,035420");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const header = page.getByTestId("phone-stock-header");
  await expect(header).toHaveAttribute("data-swipe-enabled", "true");
  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
  await expect(header).toContainText("1/3");

  const box = (await header.boundingBox())!;
  const y = box.y + 24;

  await page.mouse.move(box.x + box.width * 0.75, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.15, y, { steps: 6 });
  await page.mouse.up();

  await expect(page.getByTestId("phone-stock-name")).toHaveText("SK하이닉스");
  await expect(header).toContainText("2/3");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);

  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.85, y, { steps: 6 });
  await page.mouse.up();

  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
  await expect(header).toContainText("1/3");
  await expectNoHorizontalScroll(page);
});

test("목록 없이 연 종목 허브는 머리 넘기기가 꺼져 있고 좌우 밀기로 종목이 바뀌지 않는다", async ({ page }) => {
  await page.goto("/?screen=stock&code=005930");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const header = page.getByTestId("phone-stock-header");
  await expect(header).toHaveAttribute("data-swipe-enabled", "false");
  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");

  const box = (await header.boundingBox())!;
  const y = box.y + 24;
  await page.mouse.move(box.x + box.width * 0.75, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.15, y, { steps: 6 });
  await page.mouse.up();

  await expect(page.getByTestId("phone-stock-name")).toHaveText("삼성전자");
});

test("호가 가격을 누르면 그 가격으로 가격 알림선 시트가 열린다", async ({ page }) => {
  await page.goto("/?screen=stock&code=005930&section=book");
  const priceBtn = page.locator("button.phone-stock-book-price-btn[data-price='70200']");
  await expect(priceBtn).toBeVisible();
  await priceBtn.click();

  const dialog = page.getByRole("dialog", { name: "가격 알림선" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveValue("70200");

  await dialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole("tablist", { name: "종목 하단 메뉴" }).getByRole("tab", { name: "차트", exact: true }).click();
  await expect((await openPhoneChartMore(page)).getByRole("menuitem", { name: "가격 알림선 (1)", exact: true })).toBeVisible();
});
