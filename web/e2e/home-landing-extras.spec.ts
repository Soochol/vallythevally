import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { CommunityFixture } from "./fixtures/community";
import { homeSection, openHome } from "./fixtures/home-page";
import { serveMarketRankings } from "./fixtures/market-data";
import type { Scenario } from "./fixtures/scenario";
import { expect, test } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

function signOut(scenario: Scenario): void {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  scenario.publicMode.enable(null);
}

const topOf = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);

test("로그아웃 홈 끝에는 차트 작업 화면 미리보기가 있고, 본문에는 로그인 권유 없이 상단 단추가 로그인 창을 연다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const workspace = homeSection(home, "workspace");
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
  await homeSection(home, "funds").scrollIntoViewIfNeeded();
  await expect(homeSection(home, "workspace")).toHaveCount(0);
});

test("로그아웃 홈의 보기 막대는 볼 수 있는 구획 다섯 개만 둔다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const nav = home.getByRole("navigation", { name: "보기" });
  expect(await nav.getByRole("button").allTextContents()).toEqual(["돈의 흐름", "등락", "업종과 테마", "순위", "ETF·고래"]);
  await nav.getByRole("button", { name: "순위", exact: true }).click();
  await expect(homeSection(home, "ranking")).toBeInViewport();
  await expect(nav.locator("[aria-current='true']")).toHaveText("순위");
});

test("동작 줄이기 설정에서는 보기 단추가 부드러운 스크롤 없이 바로 그 구획으로 간다", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const home = await openHome(page);
  const breadth = homeSection(home, "breadth");
  const before = await topOf(breadth);
  const after = await home.getByRole("button", { name: "등락", exact: true }).evaluate((button) => {
    (button as HTMLButtonElement).click();
    return document.querySelector("[data-section='breadth']")!.getBoundingClientRect().top;
  });
  expect(before).toBeGreaterThan(900);
  expect(after).toBeLessThan(200);
});
