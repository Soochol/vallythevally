import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { UsIndexFuturesSnapshot } from "../src/api/generated/UsIndexFuturesSnapshot";
import { CommunityFixture } from "./fixtures/community";
import { serveMarketRankings } from "./fixtures/market-data";
import type { Scenario } from "./fixtures/scenario";
import { expect, test } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const AS_OF = 1_793_000_000;

const FUTURES: UsIndexFuturesSnapshot = {
  updatedAt: AS_OF,
  items: [
    { id: "nasdaq100", price: 28122, change: 3.75, changeRate: 0.0133, asOf: AS_OF },
    { id: "sp500", price: 7370.25, change: -1.75, changeRate: -0.0237, asOf: AS_OF },
    { id: "dow", price: 49972, change: -31, changeRate: -0.062, asOf: AS_OF },
    { id: "russell2000", price: 2705.2, change: -2.2, changeRate: -0.0813, asOf: AS_OF },
  ],
};

function signOut(scenario: Scenario): void {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  scenario.publicMode.enable(null);
}

async function openHome(page: Page): Promise<Locator> {
  await page.goto("/home");
  const home = page.getByTestId("logged-in-home");
  await expect(home.locator("[data-home-index='kospi']")).toContainText("2,650.12");
  return home;
}

const topOf = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);

async function expectFuturesGroup(home: Locator): Promise<void> {
  const indices = home.locator("[data-home-section='indices']");
  await indices.scrollIntoViewIfNeeded();
  const cards = indices.locator("[data-home-futures]");
  await expect(cards).toHaveCount(4);
  await expect(cards).toContainText([/10분 지연/, /10분 지연/, /10분 지연/, /10분 지연/]);
  await expect(cards.nth(0)).toHaveAttribute("data-home-futures", "nasdaq100_futures");
  await expect(cards.nth(0)).toContainText("나스닥100 선물");
  await expect(cards.nth(0)).toContainText("28,122.00");
  await expect(cards.nth(0).locator("[data-tone]")).toHaveAttribute("data-tone", "up");
  await expect(cards.nth(1)).toContainText("S&P500");
  await expect(cards.nth(1).locator("[data-tone]")).toHaveAttribute("data-tone", "down");
  await expect(cards.nth(3)).toContainText("러셀2000");
}

test("시장 요약은 미국 지수 선물 네 장을 값·방향 색 등락률·10분 지연 표시와 함께 보인다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/us-index-futures", { body: FUTURES });
  const home = await openHome(page);
  await expectFuturesGroup(home);
});

test("로그아웃 홈의 시장 요약도 미국 지수 선물 네 장을 값·방향 색 등락률·10분 지연 표시와 함께 보인다", async ({ page, scenario }) => {
  signOut(scenario);
  scenario.reply("/api/market-overview/us-index-futures", { body: FUTURES });
  const home = await openHome(page);
  await expectFuturesGroup(home);
});

test("로그아웃 홈 끝에는 차트 작업 화면 미리보기가 있고, 본문에는 로그인 권유 없이 상단 단추가 로그인 창을 연다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const workspace = home.locator("[data-home-section='workspace']");
  await workspace.scrollIntoViewIfNeeded();
  await expect(workspace.getByRole("img", { name: "코스피 3분 캔들 차트" })).toBeVisible();
  await expect(workspace).toContainText("차트, 호가, 관심종목, 스크리너");
  await expect(workspace.locator("[data-home-symbol='005930']")).toContainText("삼성전자");
  await expect(home.getByRole("button", { name: /로그인/ })).toHaveCount(0);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await workspace.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-workspace-start.png") });

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
});

test("로그인 홈에는 작업 화면 미리보기가 없다", async ({ page }) => {
  const home = await openHome(page);
  await home.locator("[data-home-section='investors']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-section='workspace']")).toHaveCount(0);
});

test("바로가기 줄은 첫 화면이 보이는 동안 숨고, 누르면 그 구획으로 가며 그 단추를 고른 상태로 바꾼다", async ({ page }) => {
  const home = await openHome(page);
  const nav = home.getByRole("navigation", { name: "홈 구획 바로가기" });
  const hero = home.locator("[data-home-section='hero']");
  await expect(nav).toHaveAttribute("data-stuck", "false");
  await expect(nav.locator("[data-home-nav='themes']")).toBeHidden();
  await expect(nav.locator("[aria-current='true']")).toHaveCount(0);
  const navTopAtRest = await topOf(nav);

  await hero.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => topOf(nav)).toBeLessThan(navTopAtRest - 60);
  await expect(hero).toBeInViewport();
  await expect(nav).toHaveAttribute("data-stuck", "false");

  await home.locator("[data-home-section='ranking']").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(nav).toHaveAttribute("data-stuck", "true");
  await expect(hero).not.toBeInViewport();
  const navTopStuck = await topOf(nav);

  await nav.locator("[data-home-nav='themes']").click();
  const themes = home.locator("[data-home-section='themes']");
  const gapBelowNav = async () =>
    (await topOf(themes.locator(".home-section-title"))) - (await nav.locator("ul").evaluate((el) => el.getBoundingClientRect().bottom));
  await expect.poll(gapBelowNav).toBeLessThan(120);
  expect(await gapBelowNav()).toBeGreaterThanOrEqual(0);
  await expect(nav.locator("[data-home-nav='themes']")).toHaveAttribute("aria-current", "true");
  await expect(nav.locator("[aria-current='true']")).toHaveCount(1);
  const pick = await nav.locator("[aria-current='true']").evaluate((el) => {
    const style = getComputedStyle(el);
    return { weight: style.fontWeight, background: style.backgroundColor, underline: style.textDecorationLine };
  });
  expect(pick.weight).toBe("600");
  expect(pick.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(pick.underline).toBe("none");

  await nav.locator("[data-home-nav='flow']").click();
  await expect(nav.locator("[data-home-nav='flow']")).toHaveAttribute("aria-current", "true");
  expect(Math.abs((await topOf(nav)) - navTopStuck)).toBeLessThan(2);
});

test("동작 줄이기 설정에서는 바로가기가 부드러운 스크롤 없이 바로 그 구획으로 간다", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const home = await openHome(page);
  await expect(home.getByRole("navigation", { name: "홈 구획 바로가기" })).toBeAttached();
  const landed = await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>("[data-home-nav='themes']")!;
    const section = document.querySelector("[data-home-section='themes']")!;
    const before = section.getBoundingClientRect().top;
    button.click();
    return { before, after: section.getBoundingClientRect().top };
  });
  expect(landed.before).toBeGreaterThan(900);
  expect(landed.after).toBeLessThan(200);
  const themes = home.locator("[data-home-section='themes']");
  await expect(themes.getByRole("group", { name: "테마 방향" })).toBeVisible();
  expect(Math.abs((await topOf(themes)) - landed.after)).toBeLessThan(2);
});
