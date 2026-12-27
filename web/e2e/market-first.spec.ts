import type { Page } from "@playwright/test";
import { cell, expect, test } from "./harness";
import { PHONE } from "./phone";

const market = (page: Page) => page.getByTestId("logged-in-home");
const workspace = (page: Page) => page.getByRole("main", { name: "작업 영역" });
const menuLink = (page: Page, menu: "상단 메뉴" | "옆 막대", name: string) => page.getByRole("navigation", { name: menu }).getByRole("link", { name, exact: true });

test("첫 주소는 시장을 열고 차트는 /chart에서 열린다", async ({ page }) => {
  await page.goto("/");
  await expect(market(page)).toBeVisible();
  await expect(workspace(page)).toBeHidden();
  await menuLink(page, "상단 메뉴", "차트").click();
  await expect(page).toHaveURL(/\/chart$/);
  await expect(workspace(page)).toBeVisible();
  await page.reload();
  await expect(workspace(page)).toBeVisible();
  await menuLink(page, "옆 막대", "시장").click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(market(page)).toBeVisible();
});

test("시장만 보는 동안에는 차트 창 코드를 받지 않고, 차트 메뉴에 포인터를 올리면 받는다", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (request) => { if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname); });
  const chartScripts = () => scripts.filter((path) => path.includes("/ChartWindow-"));
  await page.goto("/");
  await expect(market(page)).toBeVisible();
  await expect.poll(() => scripts.some((path) => path.includes("/SystemSettingsDialog-"))).toBe(true);
  await page.waitForLoadState("networkidle");
  expect(chartScripts()).toEqual([]);
  await menuLink(page, "상단 메뉴", "차트").hover();
  await expect.poll(chartScripts).toHaveLength(1);
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("종목이 붙은 예전 차트 주소는 /chart에서 그 종목을 연다", async ({ page }) => {
  await page.goto("/?symbol=000660&period=5m");
  await expect(page).toHaveURL(/\/chart$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("예전 시장 주소는 보던 구획을 지닌 채 첫 주소로 넘어간다", async ({ page }) => {
  await page.goto("/home?view=breadth");
  await expect(page).toHaveURL((url) => url.pathname === "/" && url.searchParams.get("view") === "breadth");
  await expect(market(page)).toBeVisible();
});

test("로그아웃한 데스크톱은 차트 주소로 와도 첫 주소의 시장을 본다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/chart");
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(market(page)).toBeVisible();
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("첫 주소와 예전 시장 주소는 휴대폰 시장을 연다", async ({ page }) => {
    await page.goto("/home");
    await expect(page).toHaveURL((url) => url.pathname === "/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  });

  test("차트 주소는 마지막으로 본 종목의 차트를 연다", async ({ page }) => {
    await page.goto("/?screen=stock&code=000660&section=info");
    await expect(page.locator("[data-phone-pane='stock']")).toBeVisible();
    await page.goto("/chart");
    await expect(page.locator("[data-phone-pane='stock'] [data-section='chart']")).toBeVisible();
    await expect(cell(page)).toHaveAttribute("aria-label", /SK하이닉스/);
  });
});
