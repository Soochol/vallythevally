import type { Page } from "@playwright/test";
import type { SymbolLogo } from "../src/api/generated/SymbolLogo";
import { type Scenario, cell, expect, test } from "./harness";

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
  await page.goto("/");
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
  expect(asked.filter((symbols) => symbols.includes("005930"))).toHaveLength(1);
});

test("그릴 수 없는 로고를 받으면 글자로 돌아간다", async ({ page, scenario }) => {
  await openWith(page, scenario, [{ symbol: "005930", svg: "<svg" }]);
  await expect(mark(page, "005930")).toHaveText("삼성");
  await expect(mark(page, "005930").locator("img")).toHaveCount(0);
});
