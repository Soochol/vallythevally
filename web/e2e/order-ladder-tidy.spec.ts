import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { TradingOpenOrder } from "../src/api/generated/TradingOpenOrder";
import { cell, DEFAULT_LAYOUT_ID, expect, type Scenario } from "./harness";
import { BASE, cellAt, chipAt, CODE, FUNDAMENTAL_FIGURES, openOrder, ordersOn, pinQuote, SETTINGS, snapshot, test, tradingApi } from "./order-window";

async function openDockedPair(
  page: Page,
  scenario: Scenario,
  options: {
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly theme?: "editorial-dark" | "editorial-light";
    readonly openOrders?: TradingOpenOrder[];
    readonly holdingQuantity?: number;
  } = {},
): Promise<void> {
  if (options.theme) {
    await page.addInitScript((key) => localStorage.setItem("vally.theme", key), options.theme);
  }
  ordersOn(scenario);
  const api = tradingApi(scenario, options.openOrders ?? []);
  if (options.holdingQuantity !== undefined) {
    api.holdings = [
      {
        code: CODE,
        name: "삼성전자",
        quantity: options.holdingQuantity,
        sellableQuantity: options.holdingQuantity,
        averagePrice: BASE - 500,
        currentPrice: BASE,
        evaluationProfit: 500 * options.holdingQuantity,
        profitRateCenti: 72,
      },
    ];
  }
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 },
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: "a", kind: "order", venue: "krx" },
    { id: "book", link: "a", kind: "book" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.34,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.5,
            first: { kind: "group", id: "g2", tabs: ["order"], active: "order" },
            second: { kind: "group", id: "g3", tabs: ["book"], active: "book" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });
  await page.setViewportSize(options.viewport ?? { width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("order-window").getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(page.getByTestId("book-window").getByTestId("price-ladder").locator(".mw-lr").first()).toBeVisible();
}

test("큰 창에서는 합계 줄이 마지막 호가 행 바로 아래에 붙고 상태 줄은 창 바닥에 남으며 평소 열 머리는 없다", async ({ page, scenario }) => {
  await openDockedPair(page, scenario, { viewport: { width: 1440, height: 900 } });
  const orderWin = page.getByTestId("order-window");
  const bookWin = page.getByTestId("book-window");

  await expect(orderWin.getByTestId("order-colhead")).toHaveCount(0);
  await expect(bookWin.getByTestId("book-column-head")).toHaveCount(0);

  const measure = async (root: typeof orderWin, footerId: string, statusId: string) => {
    const winBox = (await root.boundingBox())!;
    const lastRow = (await root.locator(".mw-lr").last().boundingBox())!;
    const footer = (await root.getByTestId(footerId).boundingBox())!;
    const status = (await root.getByTestId(statusId).boundingBox())!;
    return {
      winBottom: winBox.y + winBox.height,
      lastRowBottom: lastRow.y + lastRow.height,
      footerTop: footer.y,
      footerBottom: footer.y + footer.height,
      statusBottom: status.y + status.height,
      gapRowToFooter: footer.y - (lastRow.y + lastRow.height),
      spaceBelowFooter: status.y - (footer.y + footer.height),
      gapStatusToWin: Math.abs(status.y + status.height - (winBox.y + winBox.height)),
    };
  };

  const orderRects = await measure(orderWin, "order-totals", "order-status-slot");
  const bookRects = await measure(bookWin, "book-totals", "book-status-slot");

  expect(Math.abs(orderRects.gapRowToFooter)).toBeLessThanOrEqual(1);
  expect(orderRects.spaceBelowFooter).toBeGreaterThan(20);
  expect(orderRects.gapStatusToWin).toBeLessThanOrEqual(1);

  expect(Math.abs(bookRects.gapRowToFooter)).toBeLessThanOrEqual(1);
  expect(bookRects.spaceBelowFooter).toBeGreaterThan(20);
  expect(bookRects.gapStatusToWin).toBeLessThanOrEqual(1);
});

test("낮은 창에서는 사다리가 스크롤되고 합계 줄이 창 안에 남는다", async ({ page, scenario }) => {
  await openDockedPair(page, scenario, { viewport: { width: 1440, height: 900 } });
  const orderWin = page.getByTestId("order-window");
  const bookWin = page.getByTestId("book-window");

  await orderWin.evaluate((el) => {
    const frame = el.closest<HTMLElement>(".wm-host, .dock-body") ?? el.parentElement!;
    frame.style.height = "320px";
    frame.style.flex = "none";
  });
  await expect.poll(async () => {
    return orderWin.getByTestId("order-ladder").evaluate((el) => el.scrollHeight > el.clientHeight);
  }).toBe(true);
  const orderScroll = await orderWin.getByTestId("order-ladder").evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  const orderWinBox = (await orderWin.boundingBox())!;
  const orderFooterBox = (await orderWin.getByTestId("order-totals").boundingBox())!;
  expect(orderFooterBox.y + orderFooterBox.height).toBeLessThanOrEqual(orderWinBox.y + orderWinBox.height + 1);

  await bookWin.evaluate((el) => {
    el.setAttribute("data-ladder-density", "spacious");
    const frame = el.closest<HTMLElement>(".wm-host, .dock-body") ?? el.parentElement!;
    frame.style.height = "160px";
    frame.style.flex = "none";
  });
  await expect.poll(async () => {
    return bookWin.locator(".bk-ladder").evaluate((el) => el.scrollHeight > el.clientHeight);
  }).toBe(true);
  const bookScroll = await bookWin.locator(".bk-ladder").evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  const bookWinBox = (await bookWin.boundingBox())!;
  const bookFooterBox = (await bookWin.getByTestId("book-totals").boundingBox())!;
  expect(orderScroll.scrollHeight).toBeGreaterThan(orderScroll.clientHeight);
  expect(bookScroll.scrollHeight).toBeGreaterThan(bookScroll.clientHeight);
  expect(bookFooterBox.y + bookFooterBox.height).toBeLessThanOrEqual(bookWinBox.y + bookWinBox.height + 1);
});

for (const theme of ["editorial-light", "editorial-dark"] as const) {
  test(`호가주문창 ${theme} 테마에서 빈 주문 칸·칩 색과 굵기, 346px 셀 폭, 6자리 칩 축소, 머리 높이와 간격을 확인한다`, async ({ page, scenario }) => {
    await openDockedPair(page, scenario, {
      viewport: { width: 1440, height: 900 },
      theme,
      openOrders: [
        openOrder("0000001", "buy", BASE, 120_000),
        openOrder("0000002", "buy", BASE - 100, 12_000),
        openOrder("0000003", "sell", BASE + 200, 5),
        openOrder("0000004", "sell", BASE + 300, 1),
      ],
      holdingQuantity: 100_000,
    });
    const orderWin = page.getByTestId("order-window");
    await expect(chipAt(page, "buy", BASE)).toHaveText("120,000");
    await expect(chipAt(page, "buy", BASE - 100)).toHaveText("12,000");

    const colors = await orderWin.evaluate((root, prices) => {
      const sellEmpty = root.querySelector<HTMLElement>(`.od-cell[data-side="sell"][data-price="${prices.sellEmpty}"]`)!;
      const buyEmpty = root.querySelector<HTMLElement>(`.od-cell[data-side="buy"][data-price="${prices.buyEmpty}"]`)!;
      const sellChip = root.querySelector<HTMLElement>('.od-chip[data-side="sell"]')!;
      const buyChip = root.querySelector<HTMLElement>('.od-chip[data-side="buy"]')!;
      return {
        sellCellBg: getComputedStyle(sellEmpty).backgroundImage,
        buyCellBg: getComputedStyle(buyEmpty).backgroundImage,
        sellChipBg: getComputedStyle(sellChip).backgroundColor,
        buyChipBg: getComputedStyle(buyChip).backgroundColor,
        sellChipWeight: getComputedStyle(sellChip).fontWeight,
        buyChipWeight: getComputedStyle(buyChip).fontWeight,
      };
    }, { sellEmpty: BASE + 100, buyEmpty: BASE - 200 });
    expect(colors.sellCellBg).toContain("linear-gradient");
    expect(colors.buyCellBg).toContain("linear-gradient");
    expect(colors.sellCellBg).not.toBe(colors.buyCellBg);
    expect(colors.sellChipBg).not.toBe(colors.buyChipBg);
    expect(colors.sellChipWeight).toBe("600");
    expect(colors.buyChipWeight).toBe("600");

    await orderWin.evaluate((el) => {
      el.style.width = "346px";
      el.style.height = "800px";
      el.style.flex = "none";
    });
    await expect.poll(async () => {
      const box = (await orderWin.boundingBox())!;
      return Math.round(box.width);
    }).toBe(346);

    const cellWidth = await cellAt(page, "buy", BASE).evaluate((el) => el.getBoundingClientRect().width);
    expect(cellWidth).toBeGreaterThanOrEqual(33);
    expect(cellWidth).toBeLessThanOrEqual(36);

    const chipMetrics = await orderWin.evaluate((root, prices) => {
      const compact = root.querySelector<HTMLElement>(`.od-chip[data-price="${prices.compact}"]`)!;
      const normal = root.querySelector<HTMLElement>(`.od-chip[data-price="${prices.normal}"]`)!;
      return {
        compactFont: parseFloat(getComputedStyle(compact).fontSize),
        normalFont: parseFloat(getComputedStyle(normal).fontSize),
        compactScrollW: compact.scrollWidth,
        compactClientW: compact.clientWidth,
        compactHasAttr: compact.hasAttribute("data-compact"),
        normalHasAttr: normal.hasAttribute("data-compact"),
      };
    }, { compact: BASE, normal: BASE - 100 });
    const headerMetrics = await orderWin.evaluate((root) => {
      const accountBar = root.querySelector<HTMLElement>(".od-account-bar")!;
      const summaryRow = root.querySelector<HTMLElement>(".od-summary")!;
      const tabsRow = root.querySelector<HTMLElement>(".od-tabs-row")!;
      const textEnd = (el: Element): number => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().right;
      };
      const textStart = (el: Element): number => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().left;
      };
      const openTab = root.querySelector<HTMLElement>('[data-testid="account-tab-open"]')!;
      const holdTab = root.querySelector<HTMLElement>('[data-testid="account-tab-holdings"]')!;
      const heldQty = root.querySelector<HTMLElement>('[data-testid="summary-quantity"]')!;
      const avgFig = root.querySelector<HTMLElement>('[data-testid="summary-average"]')!;
      return {
        accountH: Math.round(accountBar.getBoundingClientRect().height),
        summaryH: Math.round(summaryRow.getBoundingClientRect().height),
        tabsH: Math.round(tabsRow.getBoundingClientRect().height),
        tabTextGap: Math.round((textStart(holdTab) - textEnd(openTab)) * 10) / 10,
        holdingTextGap: Math.round((textStart(avgFig) - textEnd(heldQty)) * 10) / 10,
      };
    });

    expect(chipMetrics.compactHasAttr).toBe(true);
    expect(chipMetrics.normalHasAttr).toBe(false);
    expect(chipMetrics.compactFont).toBeLessThan(chipMetrics.normalFont);
    expect(chipMetrics.compactScrollW).toBeLessThanOrEqual(chipMetrics.compactClientW);

    expect(headerMetrics.accountH).toBe(28);
    expect(headerMetrics.summaryH).toBe(24);
    expect(headerMetrics.tabsH).toBe(24);
    expect(headerMetrics.tabTextGap).toBeLessThanOrEqual(10);
    expect(headerMetrics.holdingTextGap).toBeLessThanOrEqual(10);
  });
}
