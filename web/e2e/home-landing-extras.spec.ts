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

test("로그아웃 홈 끝에는 차트 작업 화면 미리보기가 있고, 로그인 권유는 첫 화면에만 있으며 상단 단추가 로그인 창을 연다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const workspace = homeSection(home, "workspace");
  await workspace.scrollIntoViewIfNeeded();
  await expect(workspace.getByRole("img", { name: "코스피 3분 캔들 차트" })).toBeVisible();
  await expect(workspace).toContainText("차트, 호가, 관심종목, 스크리너");
  await expect(workspace.locator("[data-home-symbol='005930']")).toContainText("삼성전자");
  await expect(home.getByRole("button", { name: /로그인/ })).toHaveText(["로그인하고 시작하기"]);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await workspace.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-workspace-start.png") });

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
});

test("로그아웃 홈의 첫 화면은 강이 가득 덮고, 내려가면 강이 돈의 흐름 자리에 놓인다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const flow = home.locator(".rv-flow");
  await expect(home.getByRole("heading", { name: "오늘 돈은 어디로 갔을까요" })).toBeInViewport();
  await expect(home).toHaveAttribute("data-arriving", "far");
  const stage = (await page.locator(".page-stage").boundingBox())!;
  const enlarged = (await flow.boundingBox())!;
  expect(enlarged.y).toBeLessThanOrEqual(stage.y);
  expect(enlarged.y + enlarged.height).toBeGreaterThanOrEqual(stage.y + stage.height);
  expect(enlarged.width).toBeGreaterThanOrEqual(stage.width);

  const drops = home.locator(".rv-flow canvas").nth(1);
  const dropsNow = () => drops.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
  const before = await dropsNow();
  await expect.poll(dropsNow).not.toBe(before);

  await home.getByRole("button", { name: "시장 화면으로 내려가기" }).click();
  await expect(home).not.toHaveAttribute("data-arriving");
  await expect(home.getByRole("navigation", { name: "보기" })).toBeInViewport();
  const landed = (await flow.boundingBox())!;
  const slot = (await home.locator(".rv-plot").boundingBox())!;
  expect(Math.abs(landed.y - slot.y)).toBeLessThan(1);
  expect(Math.abs(landed.width - slot.width)).toBeLessThan(1);
  const block = (await home.locator(".rv-block").first().boundingBox())!;
  expect(Math.abs(block.x + block.width / 2 - (slot.x + slot.width / 2))).toBeLessThan(1);
  await expect(home.locator(".rv-bank").first()).toHaveCSS("opacity", "1");
});

test("첫 화면에서 조금 지나치게 내려가면 시장 화면 시작에 맞춘다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  await expect(home).toHaveAttribute("data-arriving", "far");
  const stage = page.locator(".page-stage");
  const scrolled = () => stage.evaluate((el) => Math.round(el.scrollTop));
  const start = await home.locator("[data-page-lead]").evaluate((el) => (el as HTMLElement).offsetHeight);
  await page.mouse.move(720, 600);
  const stopped = stage.evaluate((el) => new Promise<number>((resolve) => el.addEventListener("scrollend", () => resolve(Math.round(el.scrollTop)), { once: true })));
  await page.mouse.wheel(0, start + 60);
  expect(await stopped).toBe(start + 60);
  await expect.poll(scrolled).toBe(start);
});

test("커서를 가운데 둔 채 휠로 내려오면 마우스를 움직이기 전에는 업종이 강조되지 않는다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  await expect(home).toHaveAttribute("data-arriving", "far");
  const largest = await home.locator(".rv-block").evaluateAll((blocks) => {
    const lead = document.querySelector<HTMLElement>("[data-page-lead]")!.offsetHeight;
    const slot = document.querySelector<HTMLElement>(".rv-plot")!.getBoundingClientRect();
    const block = (blocks as HTMLElement[]).toSorted((a, b) => b.offsetHeight - a.offsetHeight)[0]!;
    return { lead, code: block.dataset.code!, x: slot.left + slot.width / 2, y: slot.top - lead + block.offsetTop };
  });
  await page.mouse.move(largest.x, largest.y);
  await page.mouse.wheel(0, largest.lead);
  await expect(home).not.toHaveAttribute("data-arriving");
  await expect(home.locator(".rv-block[data-dimmed='true']")).toHaveCount(0);
  await page.mouse.move(largest.x + 2, largest.y + 2);
  await expect(home.locator(`.rv-block[data-code='${largest.code}']`)).toHaveAttribute("data-dimmed", "false");
});

test("시장 화면 시작보다 조금 덜 내려온 자리에서도 업종에 마우스를 올리면 강조된다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  await expect(home).toHaveAttribute("data-arriving", "far");
  for (const short of [1, 20, 50]) {
    await page.mouse.move(5, 300);
    await expect(home.locator(".rv-block[data-dimmed='true']")).toHaveCount(0);
    await page.locator(".page-stage").evaluate((stage, gap) => {
      stage.scrollTo({ top: stage.querySelector<HTMLElement>("[data-page-lead]")!.offsetHeight - gap, behavior: "instant" });
    }, short);
    const block = home.locator(".rv-block").last();
    await block.hover();
    await expect(block).toHaveAttribute("data-dimmed", "false");
    await expect(home.locator(".rv-block[data-dimmed='false']")).toHaveCount(1);
  }
});

test("로그아웃 홈의 첫 화면 단추는 로그인 창을 열고, 다시 누르면 닫는다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const start = home.getByRole("button", { name: "로그인하고 시작하기" });
  const dialog = page.getByRole("dialog", { name: "로그인" });
  await start.click();
  await expect(dialog.getByRole("button", { name: "Google로 로그인" })).toBeVisible();
  await expect(start).toHaveAttribute("aria-expanded", "true");
  await start.click();
  await expect(dialog).toHaveCount(0);
});

test("로그아웃 홈 맨 아래에는 이용약관과 개인정보처리방침이 있다", async ({ page, scenario }) => {
  signOut(scenario);
  const home = await openHome(page);
  const legal = home.getByRole("navigation", { name: "약관 및 정책" });
  await legal.scrollIntoViewIfNeeded();
  await expect(legal.getByRole("link", { name: "이용약관" })).toHaveAttribute("href", "/terms.html");
  await expect(legal.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute("href", "/privacy.html");
});

test("로그인 홈에는 첫 화면 권유와 작업 화면 미리보기가 없다", async ({ page }) => {
  const home = await openHome(page);
  await expect(home.locator("[data-page-lead]")).toHaveCount(0);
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
