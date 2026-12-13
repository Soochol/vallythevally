import type { Page } from "@playwright/test";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, expect, test } from "./harness";
import { openPhoneMoreItem, PHONE } from "./phone";

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

const rail = (page: Page) => page.getByRole("navigation", { name: "페이지 메뉴" });
const shortcuts = (page: Page) => page.getByRole("region", { name: "페이지 바로가기" });
const brand = (page: Page) => page.getByRole("link", { name: "tikk", exact: true });

test.use({ clockStart: "20261109100000" });

const enableDesktopApp = (page: Page) => page.addInitScript(() => { (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {}; });

test("공개 모드에서는 세로 메뉴와 랜딩 바로가기에 모으기가 없고 다른 페이지는 그대로다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.goto("/");
  await expect(cell(page)).toBeVisible();
  await expect(rail(page).getByRole("link", { name: "시장 종합", exact: true })).toHaveCount(1);
  await expect(rail(page).getByRole("link", { name: "모으기", exact: true })).toHaveCount(0);
  await brand(page).click();
  await expect(shortcuts(page).getByRole("link", { name: /^시장 종합/ })).toHaveCount(1);
  await expect(shortcuts(page).getByRole("link", { name: /^모으기/ })).toHaveCount(0);
  await expect(shortcuts(page).getByRole("link")).toHaveCount(5);
});

test("공개 모드에서 모으기 주소로 들어가면 작업 영역으로 돌려보내고 모으기 API를 부르지 않는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await page.goto("/accumulate");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("main", { name: "작업 영역" })).toBeVisible();
  await expect(page.getByTestId("public-accumulate")).toHaveCount(0);
  const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(paths.filter((path) => path.startsWith("/v1/accumulate") || path.startsWith("/api/accumulate"))).toEqual([]);
});

test("로컬 웹에서도 세로 메뉴와 바로가기에 모으기가 없고 /accumulate는 작업 영역으로 돌려보낸다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toBeVisible();
  await expect(rail(page).getByRole("link", { name: "모으기", exact: true })).toHaveCount(0);
  await brand(page).click();
  await expect(shortcuts(page).getByRole("link", { name: /^모으기/ })).toHaveCount(0);
  await expect(shortcuts(page).getByRole("link")).toHaveCount(5);

  await page.goto("/accumulate");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("main", { name: "작업 영역" })).toBeVisible();
  await expect(page.getByTestId("public-accumulate")).toHaveCount(0);
  const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(paths.filter((path) => path.startsWith("/v1/accumulate") || path.startsWith("/api/accumulate"))).toEqual([]);
});

test("데스크톱 앱에서는 모으기가 세로 메뉴와 바로가기에 보이고 페이지가 열린다", async ({ page }) => {
  await enableDesktopApp(page);
  await page.goto("/");
  await expect(rail(page).getByRole("link", { name: "모으기", exact: true })).toHaveAttribute("href", "/accumulate");
  await rail(page).getByRole("link", { name: "모으기", exact: true }).click();
  await expect(page).toHaveURL(/\/accumulate$/);
  await expect(page.getByRole("main", { name: "모으기", exact: true })).toBeVisible();
  await brand(page).click();
  await expect(shortcuts(page).getByRole("link", { name: /^모으기/ })).toHaveAttribute("href", "/accumulate");
  await expect(shortcuts(page).getByRole("link")).toHaveCount(6);
});

test.describe("모바일 화면", () => {
  test.use(PHONE);

  test("웹(공개·로컬) 모바일 내 것 화면에는 모으기가 없고 주소로 들어가도 작업 영역으로 돌아간다", async ({ page, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    await tabs.locator("[data-phone-tab='explore']").click();
    await expect(page.locator("[data-phone-pane='explore']").getByRole("button", { name: "히트맵", exact: true })).toBeVisible();
    await tabs.locator("[data-phone-tab='me']").click();
    const mePane = page.locator("[data-phone-pane='me']");
    await expect(mePane).toBeVisible();
    await expect(mePane.getByRole("button", { name: "모으기", exact: true })).toHaveCount(0);
    await expect(mePane.getByRole("tab", { name: "모으기", exact: true })).toHaveCount(0);

    await page.goto("/accumulate");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeVisible();
    await expect(page.getByTestId("public-accumulate")).toHaveCount(0);
    const paths = scenario.requests.map((request) => new URL(request.url()).pathname);
    expect(paths.filter((path) => path.startsWith("/v1/accumulate") || path.startsWith("/api/accumulate"))).toEqual([]);
  });

  test("데스크톱 앱 모바일 화면에는 모으기가 있고 눌러서 열 수 있다", async ({ page }) => {
    await enableDesktopApp(page);
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toBeVisible();
    await openPhoneMoreItem(page, "모으기");
    await expect(page).toHaveURL(/\/accumulate$/);
    await expect(page.getByRole("main", { name: "모으기", exact: true })).toBeVisible();
  });
});
