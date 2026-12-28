import type { Page } from "@playwright/test";
import type { SymbolLogo } from "../src/api/generated/SymbolLogo";
import { type Scenario, cell, expect, SEARCH_BUTTON_TITLE, test, expectMenuOpened } from "./harness";
import { chartHead } from "./chart-head";

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#1428a0"/></svg>';
const mark = (page: Page, code: string) => page.getByRole("complementary", { name: "관심종목" }).locator(`[data-symbol-mark="${code}"]`);

async function openWith(page: Page, scenario: Scenario, logos: SymbolLogo[]) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => (i === 0 ? { ...list, symbols: ["005930", "000660"] } : list)), revision: current.revision + 1 });
  const asked: string[] = [];
  scenario.on("/api/symbol-logos", (request) => {
    asked.push(new URL(request.url()).searchParams.get("symbols") ?? "");
    return { body: logos };
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  return asked;
}

test("로고가 있는 종목은 원을 로고로 채우고 없는 종목은 글자로 남으며 한 번에 묶어 묻는다", async ({ page, scenario }) => {
  const asked = await openWith(page, scenario, [{ symbol: "005930", svg: LOGO }]);
  const image = mark(page, "005930").locator("img");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(40);
  await expect(mark(page, "005930")).toHaveText("");
  await expect(mark(page, "000660").locator("img")).toHaveCount(0);
  await expect(mark(page, "000660")).toHaveText("SK");
  expect(await mark(page, "005930").boundingBox()).toMatchObject({ width: 30, height: 30 });
  expect(await mark(page, "005930").evaluate((el) => el.closest("li")!.getBoundingClientRect().height)).toBe(46);
  expect(asked.filter((symbols) => symbols.includes("005930"))).toHaveLength(1);
});

test("차트 창 머리의 종목명 왼쪽에 16px 로고를 보이고 늦게 와도 종목명이 밀리지 않으며, 위 막대 찾기 단추에는 종목을 적지 않는다", async ({ page, scenario }) => {
  const logos = scenario.hold("/api/symbol-logos");
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const legend = chartHead(page);
  const legendMark = legend.locator('[data-symbol-mark="005930"]');
  const name = legend.getByRole("button", { name: "삼성전자" });
  await expect(legendMark).toHaveText("삼");
  const before = await name.boundingBox();
  await logos.reply({ body: [{ symbol: "005930", svg: LOGO }] satisfies SymbolLogo[] });
  await expect(legendMark.locator("img")).toBeVisible();
  const box = await legendMark.boundingBox();
  const after = await name.boundingBox();
  expect(box).toMatchObject({ width: 16, height: 16 });
  expect(after!.x).toBe(before!.x);
  expect(box!.x + box!.width).toBeLessThanOrEqual(after!.x);
  await expect(page.getByTitle(SEARCH_BUTTON_TITLE)).toBeVisible();
  await expect(page.getByTitle(SEARCH_BUTTON_TITLE).locator("[data-symbol-mark]")).toHaveCount(0);
});

test("지수 차트는 종목명 옆에 원을 그리지 않는다", async ({ page, scenario }) => {
  await openWith(page, scenario, []);
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 코스피 /);
  await expect(chartHead(page).locator("[data-symbol-mark]")).toHaveCount(0);
  await expect(page.getByTitle(SEARCH_BUTTON_TITLE).locator("[data-symbol-mark]")).toHaveCount(0);
});

test("종목 검색 줄과 미리보기에 로고를 보이고 로고가 없으면 첫 글자만 적는다", async ({ page, scenario }) => {
  await openWith(page, scenario, [{ symbol: "005930", svg: LOGO }]);
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  const row = (code: string) => dialog.getByRole("option").filter({ hasText: code });
  await expect(row("005930").locator("[data-symbol-mark] img")).toBeVisible();
  await expect(row("000660").locator("[data-symbol-mark]")).toHaveText("S");
  await expectMenuOpened(dialog);
  expect(await row("005930").locator("[data-symbol-mark]").boundingBox()).toMatchObject({ width: 24, height: 24 });
  await expect(dialog.getByRole("complementary", { name: "종목 미리보기" }).locator('[data-symbol-mark="005930"] img')).toBeVisible();
});

test("휴대폰 검색 줄은 로고가 있어도 종목명을 자르지 않고 44px 이상을 지킨다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=stock&code=000660");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("207940");
  const row = dialog.getByRole("option").filter({ hasText: "삼성바이오로직스" });
  await expect(row.locator("[data-symbol-mark]")).toHaveText("삼");
  expect(await row.locator(".truncate").first().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: test.info().outputPath("phone-search.png") });
});

test("차트 종목명을 눌러 여는 목록에도 로고를 보인다", async ({ page, scenario }) => {
  await openWith(page, scenario, [{ symbol: "005930", svg: LOGO }]);
  await chartHead(page).locator("[data-inline-symbol-trigger]").click();
  const options = page.getByTestId("inline-symbol-popover");
  await expect(options.locator('[data-code="005930"] [data-symbol-mark] img')).toBeVisible();
  await expect(options.locator('[data-code="000660"] [data-symbol-mark]')).toHaveText("S");
  await expectMenuOpened(options);
  expect(await options.locator('[data-code="005930"] [data-symbol-mark]').boundingBox()).toMatchObject({ width: 18, height: 18 });
});

test("그릴 수 없는 로고를 받으면 글자로 돌아간다", async ({ page, scenario }) => {
  await openWith(page, scenario, [{ symbol: "005930", svg: "<svg" }]);
  await expect(mark(page, "005930")).toHaveText("삼성");
  await expect(mark(page, "005930").locator("img")).toHaveCount(0);
});
