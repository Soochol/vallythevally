import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { serveRankings } from "./fixtures/ranking-data";
import { DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import {
  emulateSafeArea,
  expectNoHorizontalScroll,
  expectSafeAreaRespected,
  expectTouchTargets,
  openPhoneMenuItem,
  openPhoneMoreItem,
  openPhoneSearch,
  PHONE,
  SAFE_AREA,
} from "./phone";

const SCREENS = path.resolve("../target/ux-screens");

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

test.use(PHONE);

test("사이트 머리와 메뉴 시트·종목 머리가 safe-area 안에 놓이고 하단 탭 줄이 없다", async ({ page }) => {
  await page.goto("/");
  await emulateSafeArea(page);
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);

  const siteHeader = page.getByTestId("phone-site-header");
  await expectSafeAreaRespected(page, siteHeader);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);

  for (const button of [
    siteHeader.getByTestId("phone-menu-button"),
    siteHeader.getByTestId("phone-brand-home"),
    siteHeader.getByRole("button", { name: "종목 검색", exact: true }),
    siteHeader.getByTestId("phone-header-avatar"),
  ]) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  await siteHeader.getByTestId("phone-menu-button").click();
  const menuSheet = page.getByTestId("phone-menu-sheet");
  await expectSafeAreaRespected(page, menuSheet);
  const menuBox = (await menuSheet.boundingBox())!;
  expect(Math.round(menuBox.width)).toBe(390);
  expect(Math.round(menuBox.height)).toBe(844);
  await menuSheet.getByRole("button", { name: "메뉴 닫기", exact: true }).click();
  await expect(menuSheet).toHaveCount(0);

  await openPhoneMenuItem(page, "관심종목");
  await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
  await siteHeader.getByTestId("phone-brand-home").click();
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await page.goto("/?screen=stock");
  await emulateSafeArea(page);
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
  await expectSafeAreaRespected(page, page.getByTestId("phone-site-header"));
  await expectSafeAreaRespected(page, page.getByTestId("phone-stock-header"));
  await expectNoHorizontalScroll(page);
});

test("관심종목 화면이 safe-area 안에 놓인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660"] } : list)),
  });
  await page.goto("/");
  await emulateSafeArea(page);
  await openPhoneMenuItem(page, "관심종목");
  const watch = page.locator("section[aria-label='관심종목']");
  await expect(watch).toContainText("삼성전자");
  await expectSafeAreaRespected(page, watch);
  await expectNoHorizontalScroll(page);
});

test("스크리너 화면이 safe-area 안에 놓인다", async ({ page }) => {
  await page.goto("/");
  await emulateSafeArea(page);
  await openPhoneMoreItem(page, "스크리너");
  const screener = page.locator("aside[aria-label='스크리너']");
  await expectSafeAreaRespected(page, screener);
  await expectNoHorizontalScroll(page);
});

test("토스트가 safe-area 안에 놓인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660"] } : list)),
  });
  await page.goto("/");
  await emulateSafeArea(page);
  await openPhoneMenuItem(page, "관심종목");
  const watch = page.locator("section[aria-label='관심종목']");
  await watch.getByRole("button", { name: "편집" }).click();
  await watch.getByRole("button", { name: "삼성전자 행 동작" }).click();
  await page.getByRole("menu", { name: "삼성전자 행 동작" }).getByRole("menuitem", { name: "관심종목에서 빼기" }).click();
  const toastStack = page.locator(".ui-toast-stack");
  await expectSafeAreaRespected(page, toastStack);
  const toastBottom = await toastStack.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(toastBottom).toBeLessThanOrEqual(844 - SAFE_AREA.bottom + 0.5);
});

test("검색 시트와 시스템 설정 시트가 safe-area 안에 놓인다", async ({ page }) => {
  await page.goto("/");
  await emulateSafeArea(page);
  await openPhoneSearch(page);
  const searchDialog = page.getByRole("dialog", { name: "종목 검색" });
  await expectSafeAreaRespected(page, searchDialog);
  await page.keyboard.press("Escape");
  await expect(searchDialog).toHaveCount(0);

  await openPhoneMoreItem(page, "증권사 · 계좌");
  const settingsDialog = page.getByRole("dialog", { name: "시스템 설정" });
  await expectSafeAreaRespected(page, settingsDialog);
});

test("복원 중 뼈대와 콘텐츠 페이지가 safe-area 여백을 지킨다", async ({ page, scenario }) => {
  const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname.startsWith("/api/layouts/"));
  await page.goto("/");
  await held.received;
  await emulateSafeArea(page);
  const skeleton = page.locator("[data-shell-skeleton]");
  await expect(skeleton).toBeVisible();
  const padding = await skeleton.evaluate((el) => {
    const s = getComputedStyle(el);
    return { top: parseFloat(s.paddingTop), bottom: parseFloat(s.paddingBottom) };
  });
  expect(padding).toEqual({ top: SAFE_AREA.top, bottom: SAFE_AREA.bottom });
  held.reply({ body: scenario.documents.layout(DEFAULT_LAYOUT_ID) });
  await expect(skeleton).toHaveCount(0);

  await page.goto("/market");
  await emulateSafeArea(page);
  const market = page.getByRole("main", { name: "시장 종합", exact: true });
  await expectSafeAreaRespected(page, market);
});

test("경고 버튼과 저장 실패 띠가 safe-area 안에 놓인다", async ({ page, scenario }) => {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660"] } : list)),
  });
  await page.goto("/");
  await emulateSafeArea(page);
  await page.route("**/api/watchlists", (route) => {
    if (route.request().method() === "PUT") {
      return route.fulfill({ status: 503, json: { error: { code: "internal", message: "저장 실패" } } });
    }
    return route.fallback();
  });
  await openPhoneMenuItem(page, "관심종목");
  const watch = page.locator("section[aria-label='관심종목']");
  await watch.getByRole("button", { name: "편집" }).click();
  await watch.getByRole("button", { name: "삼성전자 행 동작" }).click();
  await page.getByRole("menu", { name: "삼성전자 행 동작" }).getByRole("menuitem", { name: "관심종목에서 빼기" }).click();
  const alert = page.getByTestId("phone-site-header").getByTestId("shell-alert");
  await expectSafeAreaRespected(page, alert);
  await expectNoHorizontalScroll(page);
  await alert.click();
  await expect(page.getByTestId("shell-alert-panel")).toContainText("바꾼 내용을 저장하지 못했습니다");
  await page.screenshot({ path: "../target/ux-screens/shell-alert-phone.png" });
  await page.keyboard.press("Escape");
  await expectSafeAreaRespected(page, page.getByTestId("phone-save-band"));
});

test("env가 0일 때 사이트 머리 치수가 유지되고 굵은 포인터 전역 터치 CSS가 적용된다", async ({ page, scenario }) => {
  serveRankings(scenario);
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "035420"] } : list)),
  });
  await page.goto("/?screen=home");
  const siteHeader = page.getByTestId("phone-site-header");
  await expect(siteHeader).toBeVisible();
  await expect(page.locator("[data-phone-pane='home'] [data-home-card='watch']")).toContainText("삼성전자");
  await shot(page, "2309-home.png");

  const geometry = await page.evaluate(() => {
    const header = document.querySelector("[data-testid='phone-site-header']")!;
    const menuBtn = header.querySelector("[data-testid='phone-menu-button']")!;
    const shell = document.querySelector(".app-shell")!;
    const headerRect = header.getBoundingClientRect();
    const shellStyle = getComputedStyle(shell);
    const btnStyle = getComputedStyle(menuBtn);
    return {
      headerWidth: Math.round(headerRect.width),
      headerHeight: Math.round(headerRect.height),
      headerTop: Math.round(headerRect.top),
      bottomNavCount: document.querySelectorAll("nav[aria-label='휴대폰 탭']").length,
      shellPaddingTop: parseFloat(shellStyle.paddingTop),
      touchAction: btnStyle.touchAction,
      overscrollY: shellStyle.overscrollBehaviorY,
      viewportContent: document.querySelector("meta[name='viewport']")?.getAttribute("content") ?? "",
    };
  });
  expect(geometry.headerWidth).toBe(390);
  expect(geometry.headerHeight).toBeGreaterThanOrEqual(48);
  expect(geometry.headerTop).toBe(0);
  expect(geometry.bottomNavCount).toBe(0);
  expect(geometry.shellPaddingTop).toBe(0);
  expect(geometry.touchAction).toBe("manipulation");
  expect(geometry.overscrollY).toBe("none");
  expect(geometry.viewportContent).toContain("viewport-fit=cover");
  expect(geometry.viewportContent).toContain("interactive-widget=resizes-content");

  await siteHeader.getByTestId("phone-menu-button").click();
  await expect(page.getByTestId("phone-menu-sheet")).toBeVisible();
  await shot(page, "2309-menu.png");
  await page.getByTestId("phone-menu-sheet").getByRole("button", { name: "관심종목", exact: true }).click();
  await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
  await shot(page, "2309-watch.png");

  await page.goto("/?screen=explore");
  await expect(page.locator("#phone-explore-ranking tbody tr")).toHaveCount(6);
  await shot(page, "2309-explore.png");
});
