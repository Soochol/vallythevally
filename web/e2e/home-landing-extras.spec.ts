import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { UsIndexFuturesSnapshot } from "../src/api/generated/UsIndexFuturesSnapshot";
import { CommunityFixture } from "./fixtures/community";
import { serveMarketRankings } from "./fixtures/market-data";
import type { Scenario } from "./fixtures/scenario";
import { expect, fixedWait, test } from "./harness";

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
  await expect(home.locator("[data-home-section='hero']").getByTestId("home-index-level")).toHaveText("2,650.12");
  return home;
}

const topOf = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);

async function expectFuturesGroup(home: Locator): Promise<void> {
  const indices = home.locator("[data-home-section='indices']");
  await indices.scrollIntoViewIfNeeded();
  const group = indices.getByRole("group", { name: "미국 선물 · 10분 지연" });
  await expect(group).toContainText("10분 지연");
  const cards = group.locator("[data-home-futures]");
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(0)).toHaveAttribute("data-home-futures", "nasdaq100_futures");
  await expect(cards.nth(0)).toContainText("나스닥100");
  await expect(cards.nth(0)).toContainText("28,122.00");
  await expect(cards.nth(0).locator(".home-futures-rate")).toHaveAttribute("data-tone", "up");
  await expect(cards.nth(1)).toContainText("S&P500");
  await expect(cards.nth(1).locator(".home-futures-rate")).toHaveAttribute("data-tone", "down");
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

test("로그아웃 홈 끝에는 작업 영역 소개와 로그인 권유가 있고, 권유 단추는 로그인 창을 연다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const workspace = home.locator("[data-home-section='workspace']");
  await workspace.scrollIntoViewIfNeeded();
  await expect(workspace.getByRole("img", { name: "차트·호가·관심종목·스크리너를 한 화면에 놓은 작업 영역 그림" })).toBeVisible();
  await expect(workspace.locator("[data-home-feature]")).toHaveText([/차트/, /호가/, /관심종목/, /스크리너/]);
  await expect(home.locator("[data-home-nav='workspace']")).toHaveText("작업 영역");

  const start = home.locator("[data-home-section='start']");
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeVisible();
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await workspace.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(workspace.locator("xpath=..")).toHaveAttribute("data-reveal", "shown");
  await expect(start.locator("xpath=..")).toHaveAttribute("data-reveal", "shown");
  await fixedWait(page, 700, "드러남 전환이 끝난 뒤 증거 화면을 찍는다");
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-workspace-start.png") });

  await start.getByRole("button", { name: "로그인하고 시작하기" }).click();
  await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
});

test("로그인 홈에는 작업 영역 소개와 로그인 권유가 없다", async ({ page }) => {
  const home = await openHome(page);
  await home.locator("[data-home-section='community']").scrollIntoViewIfNeeded();
  await expect(home.locator("[data-home-section='workspace']")).toHaveCount(0);
  await expect(home.locator("[data-home-section='start']")).toHaveCount(0);
  await expect(home.locator("[data-home-nav='workspace']")).toHaveCount(0);
});

test("바로가기 줄은 히어로가 보이는 동안 붙지 않고, 누르면 그 구획으로 가며 그 단추를 고른 상태로 바꾼다", async ({ page }) => {
  const home = await openHome(page);
  const nav = home.getByRole("navigation", { name: "홈 구획 바로가기" });
  const hero = home.locator("[data-home-section='hero']");
  await expect(nav).toHaveAttribute("data-stuck", "false");
  await expect(nav.locator("[aria-current='true']")).toHaveCount(0);
  const navTopAtRest = await topOf(nav);

  await hero.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => topOf(nav)).toBeLessThan(navTopAtRest - 60);
  await expect(hero).toBeInViewport();
  await expect(nav).toHaveAttribute("data-stuck", "false");

  await nav.locator("[data-home-nav='themes']").click();
  const themes = home.locator("[data-home-section='themes']");
  await expect.poll(async () => Math.round((await topOf(themes)) - (await nav.evaluate((el) => el.getBoundingClientRect().bottom)))).toBeLessThan(40);
  await expect(nav).toHaveAttribute("data-stuck", "true");
  await expect(hero).not.toBeInViewport();
  const navTopStuck = await topOf(nav);
  await expect(nav.locator("[data-home-nav='themes']")).toHaveAttribute("aria-current", "true");
  await expect(nav.locator("[aria-current='true']")).toHaveCount(1);
  const pick = await nav.locator("[aria-current='true']").evaluate((el) => {
    const style = getComputedStyle(el);
    return { weight: style.fontWeight, background: style.backgroundColor, underline: style.textDecorationLine };
  });
  expect(pick.weight).toBe("600");
  expect(pick.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(pick.underline).toBe("none");

  await nav.locator("[data-home-nav='indices']").click();
  await expect(nav.locator("[data-home-nav='indices']")).toHaveAttribute("aria-current", "true");
  expect(Math.abs((await topOf(nav)) - navTopStuck)).toBeLessThan(2);
});

test("동작 줄이기 설정에서는 바로가기가 부드러운 스크롤 없이 바로 그 구획으로 간다", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const home = await openHome(page);
  await expect(home.getByRole("navigation", { name: "홈 구획 바로가기" })).toBeVisible();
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
  await expect(themes.locator("[data-home-theme], .home-state, [role='status'], [role='alert']").first()).toBeVisible();
  expect(Math.abs((await topOf(themes)) - landed.after)).toBeLessThan(2);});
