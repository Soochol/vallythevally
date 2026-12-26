import type { OrderBook } from "../src/api/generated/OrderBook";
import { closeAt, closeDepthPoint, emptyOrderBook, stubClosingDepth } from "./fixtures/closing-book";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES, nxtTraded } from "./order-window";
import { pressChart } from "./phone-chart-touch";
import { emulateSafeArea, expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE, openPhonePlace, expectSafeAreaRespected } from "./phone";

const LANDSCAPE_SAFE_AREA = { top: 0, right: 0, bottom: 21, left: 47 } as const;

function activeBookSubs(scenario: Scenario): number {
  const subs = new Set<string>();
  for (const m of scenario.live.messages) {
    if (m.type === "subscribe_feed" && m.kind === "book") subs.add(m.sub);
    else if (m.type === "unsubscribe") subs.delete(m.sub);
  }
  return subs.size;
}

function seedStockBook(scenario: Scenario, code = "005930") {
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

test.describe("844×390 휴대폰 가로", () => {
  test.use(PHONE_LANDSCAPE);

  test("종목 허브 가로는 머리와 하단 메뉴 없이 차트와 차트 도구 한 줄만 두고, 접을 수 있는 호가 띠와 차트 높이 300px 이상을 확보한다", async ({ page, scenario }) => {
    seedStockBook(scenario);
    await page.goto("/?screen=stock&code=005930");
    const chart = chartOf(cell(page));
    await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expect(page.locator(".desktop-topbar")).toBeHidden();
    await expect(page.locator(".page-rail")).toHaveCount(0);
    await expect(page.locator(".drawing-toolbar")).toHaveCount(0);
    await expect(page.getByTestId("phone-tab-bar")).toBeHidden();
    await expect(page.getByTestId("phone-stock-header")).toHaveCount(0);
    await expect(page.getByRole("tablist", { name: "종목 하단 메뉴" })).toHaveCount(0);
    await expect(page.getByTestId("phone-stock-action-bar")).toHaveCount(0);
    await expect(page.getByTestId("phone-stock-landscape-book")).toHaveCount(0);
    expect(activeBookSubs(scenario)).toBe(0);
    await expectNoHorizontalScroll(page);

    const toolbar = page.getByTestId("phone-chart-toolbar");
    const chips = await toolbar.getByRole("navigation", { name: "봉 주기" }).locator("[data-period-chip]").evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent ?? "").trim()),
    );
    expect(chips).toEqual(["5분", "일", "주", "월"]);
    await expect(toolbar.getByRole("button", { name: "다른 주기", exact: true })).toBeVisible();
    for (const name of ["지표", "가격 알림선", "그리기", "차트 이미지 내려받기", "호가 띠", "세로로"]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(toolbar.getByRole("button", { name: "복기", exact: true })).toHaveCount(0);

    const layout = await page.evaluate(() => {
      const bar = document.querySelector("[data-testid='phone-chart-toolbar']")!.getBoundingClientRect();
      const stage = document.querySelector("main[aria-label='칸']")!.getBoundingClientRect();
      return {
        barBottom: Math.round(bar.bottom),
        barHeight: Math.round(bar.height),
        barBelowStage: bar.top >= stage.bottom - 0.5,
        mainHeight: Math.round(stage.height),
      };
    });

    expect(layout.barBelowStage).toBe(true);
    expect(layout.barBottom).toBe(390);
    expect(layout.barHeight).toBeLessThanOrEqual(52);
    expect(layout.mainHeight).toBeGreaterThanOrEqual(300);

    await expectTouchTargets(page, { allow: [".chart-legend button", "[data-indicator-row] button"] });

    await toolbar.getByRole("button", { name: "호가 띠", exact: true }).click();
    await expect(page.getByTestId("phone-stock-landscape-book")).toBeVisible();
    await pollSaved(() => activeBookSubs(scenario)).toBe(1);

    await toolbar.getByRole("button", { name: "호가 띠", exact: true }).click();
    await expect(page.getByTestId("phone-stock-landscape-book")).toHaveCount(0);
    await pollSaved(() => activeBookSubs(scenario)).toBe(0);

    await toolbar.getByRole("button", { name: "그리기", exact: true }).click();
    await expect(toolbar.getByRole("button", { name: "그리기", exact: true })).toHaveAttribute("aria-pressed", "true");

    const chartBox = (await chart.boundingBox())!;
    await page.mouse.click(chartBox.x + chartBox.width * 0.25, chartBox.y + chartBox.height * 0.65);
    await page.mouse.click(chartBox.x + chartBox.width * 0.65, chartBox.y + chartBox.height * 0.35);
    await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);
    expect(scenario.documents.drawings("005930")[0]?.tool).toBe("trendline");
    await expect(toolbar.getByRole("button", { name: "그리기", exact: true })).toHaveAttribute("aria-pressed", "false");

    await toolbar.getByRole("button", { name: "세로로", exact: true }).click();
    await expect(page.getByTestId("phone-stock-header")).toBeVisible();
    await expect(page.getByRole("tablist", { name: "종목 하단 메뉴" })).toBeVisible();
  });

  test("가로에서 차트를 길게 누르면 범례 자리에 시가·고가·저가·종가가 보이고 떼면 이동평균으로 돌아온다", async ({ page }) => {
    await page.goto("/?screen=stock&code=005930");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    const legend = page.getByTestId("phone-chart-legend-bar");
    await expect(legend).toContainText("20");
    const finger = await pressChart(page, 0.4);
    for (const label of ["시", "고", "저", "종"]) {
      await expect(legend.locator("em").filter({ hasText: label })).toBeInViewport({ ratio: 1 });
    }
    await finger.lift();
    await expect(legend.locator("em")).toHaveCount(0);
  });

  test("가로 safe-area가 있을 때 사이트 머리가 --safe-left를 지키고 종목 허브도 차트 높이 300px 이상을 유지한다", async ({ page }) => {
    await page.goto("/?screen=home");
    await emulateSafeArea(page, LANDSCAPE_SAFE_AREA);
    const header = page.getByTestId("phone-site-header");
    await expect(header).toBeVisible();
    await expectSafeAreaRespected(page, page.getByTestId("phone-tab-bar"), LANDSCAPE_SAFE_AREA);

    const headerMetrics = await page.evaluate(() => {
      const el = document.querySelector("[data-testid='phone-site-header']")!;
      const btnRect = el.querySelector("[data-testid='phone-brand-home']")!.getBoundingClientRect();
      return {
        btnLeft: Math.round(btnRect.left),
        btnWidth: Math.round(btnRect.width),
        btnHeight: Math.round(btnRect.height),
      };
    });

    expect(headerMetrics.btnLeft).toBeGreaterThanOrEqual(LANDSCAPE_SAFE_AREA.left);
    expect(headerMetrics.btnWidth).toBeGreaterThanOrEqual(44);
    expect(headerMetrics.btnHeight).toBeGreaterThanOrEqual(44);

    await page.goto("/?screen=stock&code=005930");
    await emulateSafeArea(page, LANDSCAPE_SAFE_AREA);
    const mainHeight = await page.locator("main[aria-label='칸']").evaluate((el) => Math.round(el.getBoundingClientRect().height));
    expect(mainHeight).toBeGreaterThanOrEqual(300);
  });

  test("가로에서 하단 관심 칸으로 관심종목을 열면 가로 넘침 없이 표시된다", async ({ page }) => {
    await page.goto("/?screen=home");
    await openPhonePlace(page, "관심종목");
    const watch = page.locator("section[aria-label='관심종목']");
    await expect(watch).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

test.describe("767×390 휴대폰 가로", () => {
  test.use({ viewport: { width: 767, height: 390 }, isMobile: true, hasTouch: true });

  test("767×390에서도 가로 배치와 차트 높이 300px 이상을 유지한다", async ({ page }) => {
    await page.goto("/?screen=stock&code=005930");
    await expect(page.locator(".desktop-topbar")).toBeHidden();
    await expect(page.getByTestId("phone-stock-header")).toHaveCount(0);
    await expect(page.getByTestId("phone-chart-toolbar").getByRole("button", { name: "세로로", exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
    const mainHeight = await page.locator("main[aria-label='칸']").evaluate((el) => Math.round(el.getBoundingClientRect().height));
    expect(mainHeight).toBeGreaterThanOrEqual(300);
  });
});

test.describe("태블릿 가로 1024×768 터치", () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true });

  test("높이 30rem 이상 터치 환경은 데스크톱 위 막대를 유지한다", async ({ page }) => {
    await page.goto("/chart");
    await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "옆 막대" })).toBeVisible();
    await expect(page.getByTestId("phone-site-header")).toHaveCount(0);
  });
});

test.describe("데스크톱 낮은 창 1440×300 마우스", () => {
  test.use({ viewport: { width: 1440, height: 300 }, hasTouch: false });

  test("정밀 포인터 낮은 창은 데스크톱 위 막대를 유지한다", async ({ page }) => {
    await page.goto("/chart");
    await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeVisible();
    await expect(page.getByTestId("phone-site-header")).toHaveCount(0);
  });
});

test.describe("세로→가로 회전 유지", () => {
  test.use(PHONE);

  test("390×844에서 844×390으로 회전해도 차트 칸이 다시 마운트되지 않고 봉이 줄지 않는다", async ({ page, scenario }) => {
    seedStockBook(scenario);
    await page.goto("/?screen=stock&code=005930");
    const chart = chartOf(cell(page));
    await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    const initialCount = Number(await chart.getAttribute("data-bar-count"));

    await page.evaluate(() => {
      const target = document.querySelector("[data-bar-count]") as HTMLElement;
      target.dataset.rotationKeep = "1";
      const log: string[] = [];
      (window as unknown as { __barCounts: string[] }).__barCounts = log;
      new MutationObserver(() => {
        log.push(target.getAttribute("data-bar-count") ?? "");
      }).observe(target, { attributes: true, attributeFilter: ["data-bar-count"] });
    });

    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByTestId("phone-chart-toolbar").getByRole("button", { name: "세로로", exact: true })).toBeVisible();

    const state = await page.evaluate(() => {
      const target = document.querySelector("[data-bar-count]") as HTMLElement | null;
      return {
        kept: target?.dataset.rotationKeep ?? null,
        barCount: Number(target?.getAttribute("data-bar-count")),
        seen: ((window as unknown as { __barCounts?: string[] }).__barCounts ?? []).map(Number),
      };
    });

    expect(state.kept).toBe("1");
    expect(Math.min(state.barCount, ...state.seen)).toBeGreaterThanOrEqual(initialCount);
  });
});

test.describe("844×390 휴대폰 가로 정규장 마감 호가", () => {
  test.use({ ...PHONE_LANDSCAPE, clockStart: "20261109154000" });

  test("NXT 미지원 종목은 15:30 뒤 가로 호가 띠를 열면 서버 마감 잔량과 15:30 마감 호가 안내를 보인다", async ({ page, scenario }) => {
    const code = "005930";

    nxtTraded(scenario, false);
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: emptyOrderBook(code) });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
      body: { symbol: code, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
    });
    stubClosingDepth(scenario, code, [
      closeDepthPoint("15:29:00", 2),
      { t: closeAt("15:30:00"), asks: [[70_100, 0]], bids: [[70_000, 0]] },
      closeDepthPoint("15:31:00", 9),
    ]);

    await page.goto(`/?screen=stock&code=${code}`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    await page.getByTestId("phone-chart-toolbar").getByRole("button", { name: "호가 띠", exact: true }).click();
    const strip = page.getByTestId("phone-stock-landscape-book");
    await expect(strip).toBeVisible();
    await expect(strip.getByTestId("phone-land-closing-book")).toHaveText("15:30 마감 호가");
    await expect(strip.locator("[data-land-book-qty]")).toHaveText(["800", "1,000", "1,200", "600"]);
    await expectNoHorizontalScroll(page);
  });
});
