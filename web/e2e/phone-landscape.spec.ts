import type { OrderBook } from "../src/api/generated/OrderBook";
import type { QuoteDepthPoint } from "../src/api/generated/QuoteDepthPoint";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES, nxtTraded } from "./order-window";
import { emulateSafeArea, expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE } from "./phone";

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

  test("종목 허브 가로는 데스크톱 크롬·탭 줄 없이 한 줄 머리(분·일·주·월·지표·그리기·세로로), 접을 수 있는 호가 띠와 차트 높이 300px 이상을 확보한다", async ({ page, scenario }) => {
    seedStockBook(scenario);
    await page.goto("/?screen=stock&code=005930");
    const chart = chartOf(cell(page));
    await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expect(page.locator(".desktop-topbar")).toBeHidden();
    await expect(page.locator(".page-rail")).toHaveCount(0);
    await expect(page.locator(".drawing-toolbar")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
    await expect(page.getByTestId("phone-stock-action-bar")).toHaveCount(0);
    await expect(page.getByTestId("phone-stock-landscape-book")).toHaveCount(0);
    expect(activeBookSubs(scenario)).toBe(0);
    await expectNoHorizontalScroll(page);

    const head = page.getByTestId("phone-stock-landscape-head");
    const chips = await head.getByRole("navigation", { name: "봉 주기" }).locator("button").evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent ?? "").trim()),
    );
    expect(chips).toEqual(["분", "일", "주", "월"]);
    await expect(head.getByRole("button", { name: "지표", exact: true })).toBeVisible();
    await expect(head.getByRole("button", { name: "그리기", exact: true })).toBeVisible();
    await expect(head.getByRole("button", { name: "호가 띠", exact: true })).toBeVisible();
    await expect(head.getByRole("button", { name: "세로로", exact: true })).toBeVisible();

    const layout = await page.evaluate(() => {
      const headEl = document.querySelector("[data-testid='phone-stock-landscape-head']")!.getBoundingClientRect();
      const main = document.querySelector("main[aria-label='칸']")!.getBoundingClientRect();
      return {
        headTop: Math.round(headEl.top),
        headHeight: Math.round(headEl.height),
        mainHeight: Math.round(main.height),
      };
    });

    expect(layout.headTop).toBe(0);
    expect(layout.headHeight).toBeLessThanOrEqual(52);
    expect(layout.mainHeight).toBeGreaterThanOrEqual(300);

    await expectTouchTargets(page, { allow: [".chart-legend button", "[data-indicator-row] button"] });

    await head.getByRole("button", { name: "호가 띠", exact: true }).click();
    await expect(page.getByTestId("phone-stock-landscape-book")).toBeVisible();
    await pollSaved(() => activeBookSubs(scenario)).toBe(1);

    await head.getByRole("button", { name: "호가 띠", exact: true }).click();
    await expect(page.getByTestId("phone-stock-landscape-book")).toHaveCount(0);
    await pollSaved(() => activeBookSubs(scenario)).toBe(0);

    await head.getByRole("button", { name: "그리기", exact: true }).click();
    await expect(head.getByRole("button", { name: "그리기", exact: true })).toHaveAttribute("aria-pressed", "true");

    const chartBox = (await chart.boundingBox())!;
    await page.mouse.click(chartBox.x + chartBox.width * 0.25, chartBox.y + chartBox.height * 0.65);
    await page.mouse.click(chartBox.x + chartBox.width * 0.65, chartBox.y + chartBox.height * 0.35);
    await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);
    expect(scenario.documents.drawings("005930")[0]?.tool).toBe("trendline");
    await expect(head.getByRole("button", { name: "그리기", exact: true })).toHaveAttribute("aria-pressed", "false");

    await head.getByRole("button", { name: "세로로", exact: true }).click();
    await expect(page.getByTestId("phone-stock-header")).toBeVisible();
  });

  test("가로 safe-area가 있을 때 탭 화면 레일이 --safe-left를 포함하고 종목 허브도 차트 높이 300px 이상을 유지한다", async ({ page }) => {
    await page.goto("/?tab=home");
    await emulateSafeArea(page, LANDSCAPE_SAFE_AREA);
    const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    await expect(tabs).toBeVisible();

    const tabMetrics = await page.evaluate(() => {
      const nav = document.querySelector("nav[aria-label='휴대폰 탭']")!;
      const navRect = nav.getBoundingClientRect();
      const btnRect = nav.querySelector("button")!.getBoundingClientRect();
      return {
        navWidth: Math.round(navRect.width),
        btnLeft: Math.round(btnRect.left),
        btnWidth: Math.round(btnRect.width),
        btnHeight: Math.round(btnRect.height),
      };
    });

    expect(tabMetrics.navWidth).toBe(56 + LANDSCAPE_SAFE_AREA.left);
    expect(tabMetrics.btnLeft).toBeGreaterThanOrEqual(LANDSCAPE_SAFE_AREA.left);
    expect(tabMetrics.btnWidth).toBeGreaterThanOrEqual(44);
    expect(tabMetrics.btnHeight).toBeGreaterThanOrEqual(44);

    await page.goto("/?screen=stock&code=005930");
    await emulateSafeArea(page, LANDSCAPE_SAFE_AREA);
    const mainHeight = await page.locator("main[aria-label='칸']").evaluate((el) => Math.round(el.getBoundingClientRect().height));
    expect(mainHeight).toBeGreaterThanOrEqual(300);
  });

  test("가로에서 관심종목 탭을 열면 왼쪽 레일 옆에 겹침 화면이 표시된다", async ({ page }) => {
    await page.goto("/?tab=home");
    const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    await tabs.getByRole("button", { name: "관심종목" }).click();
    const watch = page.locator("section[aria-label='관심종목']");
    await expect(watch).toBeVisible();
    const bounds = await page.evaluate(() => {
      const nav = document.querySelector("nav[aria-label='휴대폰 탭']")!.getBoundingClientRect();
      const section = document.querySelector("section[aria-label='관심종목']")!.getBoundingClientRect();
      return { navRight: Math.round(nav.right), sectionLeft: Math.round(section.left) };
    });
    expect(bounds.sectionLeft).toBeGreaterThanOrEqual(bounds.navRight);
  });
});

test.describe("767×390 휴대폰 가로", () => {
  test.use({ viewport: { width: 767, height: 390 }, isMobile: true, hasTouch: true });

  test("767×390에서도 가로 배치와 차트 높이 300px 이상을 유지한다", async ({ page }) => {
    await page.goto("/?screen=stock&code=005930");
    await expect(page.locator(".desktop-topbar")).toBeHidden();
    await expect(page.getByTestId("phone-stock-landscape-head")).toBeVisible();
    await expectNoHorizontalScroll(page);
    const mainHeight = await page.locator("main[aria-label='칸']").evaluate((el) => Math.round(el.getBoundingClientRect().height));
    expect(mainHeight).toBeGreaterThanOrEqual(300);
  });
});

test.describe("태블릿 가로 1024×768 터치", () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true });

  test("높이 30rem 이상 터치 환경은 데스크톱 위 막대를 유지한다", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "페이지 메뉴" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
  });
});

test.describe("데스크톱 낮은 창 1440×300 마우스", () => {
  test.use({ viewport: { width: 1440, height: 300 }, hasTouch: false });

  test("정밀 포인터 낮은 창은 데스크톱 위 막대를 유지한다", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
  });
});

test.describe("세로→가로 회전 유지", () => {
  test.use(PHONE);

  test("390×844에서 844×390으로 회전해도 차트 칸이 다시 마운트되지 않고 봉 수가 유지된다", async ({ page, scenario }) => {
    seedStockBook(scenario);
    await page.goto("/?screen=stock&code=005930");
    const chart = chartOf(cell(page));
    await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    const initialCount = await chart.getAttribute("data-bar-count");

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
    await expect(page.getByTestId("phone-stock-landscape-head")).toBeVisible();

    const state = await page.evaluate(() => {
      const target = document.querySelector("[data-bar-count]") as HTMLElement | null;
      return {
        kept: target?.dataset.rotationKeep ?? null,
        barCount: target?.getAttribute("data-bar-count") ?? null,
        droppedToZero: ((window as unknown as { __barCounts?: string[] }).__barCounts ?? []).includes("0"),
      };
    });

    expect(state.kept).toBe("1");
    expect(state.barCount).toBe(initialCount);
    expect(state.droppedToZero).toBe(false);
  });
});

test.describe("844×390 휴대폰 가로 정규장 마감 호가", () => {
  test.use({ ...PHONE_LANDSCAPE, clockStart: "20261109154000" });

  test("NXT 미지원 종목은 15:30 뒤 가로 호가 띠를 열면 서버 마감 잔량과 15:30 마감 호가 안내를 보인다", async ({ page, scenario }) => {
    const code = "005930";
    const closeAt = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);
    const point = (clock: string, scale: number): QuoteDepthPoint => ({
      t: closeAt(clock),
      asks: [[70_100, 500 * scale], [70_200, 400 * scale]],
      bids: [[70_000, 600 * scale], [69_900, 300 * scale]],
    });
    const emptyBook: OrderBook = {
      symbol: code,
      asks: [],
      bids: [],
      totalAskQuantity: 0,
      totalBidQuantity: 0,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    };

    nxtTraded(scenario, false);
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: emptyBook });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
      body: { symbol: code, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
    });
    scenario.on(
      (url) => url.pathname === `/api/symbols/${code}/quote-depth` && url.searchParams.get("source") === "close" && url.searchParams.get("period") === "1m",
      () => ({
        body: {
          available: true,
          venue: "combined",
          source: "close",
          days: [],
          points: [
            point("15:29:00", 2),
            { t: closeAt("15:30:00"), asks: [[70_100, 0]], bids: [[70_000, 0]] },
            point("15:31:00", 9),
          ],
        },
      }),
    );

    await page.goto(`/?screen=stock&code=${code}`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    await page.getByTestId("phone-stock-landscape-head").getByRole("button", { name: "호가 띠", exact: true }).click();
    const strip = page.getByTestId("phone-stock-landscape-book");
    await expect(strip).toBeVisible();
    await expect(strip.getByTestId("phone-land-closing-book")).toHaveText("15:30 마감 호가");
    await expect(strip.locator("[data-land-book-row] span.relative")).toHaveText(["800", "1,000", "1,200", "600"]);
    await expectNoHorizontalScroll(page);
  });
});
