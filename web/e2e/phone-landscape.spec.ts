import { cell, chartOf, expect, test } from "./harness";
import { emulateSafeArea, expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE } from "./phone";

const LANDSCAPE_SAFE_AREA = { top: 0, right: 0, bottom: 21, left: 47 } as const;

test.describe("844×390 휴대폰 가로", () => {
  test.use(PHONE_LANDSCAPE);

  test("데스크톱 크롬 없이 왼쪽 세로 레일과 한 줄 머리로 차트 높이 300px 이상을 확보한다", async ({ page }) => {
    await page.goto("/");
    const chart = chartOf(cell(page));
    await expect(chart).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expect(page.locator(".desktop-topbar")).toBeHidden();
    await expect(page.locator(".page-rail")).toHaveCount(0);
    await expect(page.locator(".drawing-toolbar")).toHaveCount(0);

    const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    await expect(tabs).toBeVisible();
    await expectNoHorizontalScroll(page);

    const layout = await page.evaluate(() => {
      const nav = document.querySelector("nav[aria-label='휴대폰 탭']")!.getBoundingClientRect();
      const head = document.querySelector("[class*='grid-area:mhead']")!.getBoundingClientRect();
      const period = document.querySelector("[class*='grid-area:mper']")!.getBoundingClientRect();
      const main = document.querySelector("main[aria-label='칸']")!.getBoundingClientRect();
      return {
        navLeft: Math.round(nav.left),
        navWidth: Math.round(nav.width),
        navHeight: Math.round(nav.height),
        headTop: Math.round(head.top),
        headHeight: Math.round(head.height),
        periodTop: Math.round(period.top),
        periodHeight: Math.round(period.height),
        mainLeft: Math.round(main.left),
        mainHeight: Math.round(main.height),
      };
    });

    expect(layout.navLeft).toBe(0);
    expect(layout.navWidth).toBe(56);
    expect(layout.navHeight).toBeGreaterThanOrEqual(380);
    expect(layout.headTop).toBe(layout.periodTop);
    expect(layout.headHeight).toBeLessThanOrEqual(52);
    expect(layout.periodHeight).toBeLessThanOrEqual(52);
    expect(layout.mainLeft).toBeGreaterThanOrEqual(56);
    expect(layout.mainHeight).toBeGreaterThanOrEqual(300);

    await expectTouchTargets(page, { allow: [".chart-legend button", "[data-indicator-row] button"] });
  });

  test("가로 safe-area가 있을 때 레일이 --safe-left를 포함하고 차트 높이 300px 이상을 유지한다", async ({ page }) => {
    await page.goto("/");
    await emulateSafeArea(page, LANDSCAPE_SAFE_AREA);
    const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    await expect(tabs).toBeVisible();

    const metrics = await page.evaluate(() => {
      const nav = document.querySelector("nav[aria-label='휴대폰 탭']")!;
      const navRect = nav.getBoundingClientRect();
      const mainRect = document.querySelector("main[aria-label='칸']")!.getBoundingClientRect();
      const btnRect = nav.querySelector("button")!.getBoundingClientRect();
      return {
        navWidth: Math.round(navRect.width),
        btnLeft: Math.round(btnRect.left),
        btnWidth: Math.round(btnRect.width),
        btnHeight: Math.round(btnRect.height),
        mainHeight: Math.round(mainRect.height),
      };
    });

    expect(metrics.navWidth).toBe(56 + LANDSCAPE_SAFE_AREA.left);
    expect(metrics.btnLeft).toBeGreaterThanOrEqual(LANDSCAPE_SAFE_AREA.left);
    expect(metrics.btnWidth).toBeGreaterThanOrEqual(44);
    expect(metrics.btnHeight).toBeGreaterThanOrEqual(44);
    expect(metrics.mainHeight).toBeGreaterThanOrEqual(300);
  });

  test("가로에서 관심종목 탭을 열면 왼쪽 레일 옆에 겹침 화면이 표시된다", async ({ page }) => {
    await page.goto("/");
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
    await page.goto("/");
    await expect(page.locator(".desktop-topbar")).toBeHidden();
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeVisible();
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
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeHidden();
  });
});

test.describe("데스크톱 낮은 창 1440×300 마우스", () => {
  test.use({ viewport: { width: 1440, height: 300 }, hasTouch: false });

  test("정밀 포인터 낮은 창은 데스크톱 위 막대를 유지한다", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeHidden();
  });
});

test.describe("세로→가로 회전 유지", () => {
  test.use(PHONE);

  test("390×844에서 844×390으로 회전해도 차트 칸이 다시 마운트되지 않고 봉 수가 유지된다", async ({ page }) => {
    await page.goto("/");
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
    await expect.poll(() => page.locator("nav[aria-label='휴대폰 탭']").evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(56);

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
