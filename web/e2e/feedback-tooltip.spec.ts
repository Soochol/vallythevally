import type { Page } from "@playwright/test";
import { cell, chartPeriods, expect, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const AWAY = { x: 700, y: 450 };

async function open(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const searchButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "종목·창·지표·명령 찾기", exact: true });
const dayButton = (page: Page) => chartPeriods(page).getByRole("button", { name: "일", exact: true });

test("마우스를 올려도 툴팁은 뜨지 않고 기본 title만 숨기며 초점에서는 툴팁이 뜬다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const tip = page.getByRole("tooltip");
  const search = searchButton(page);
  const day = dayButton(page);

  await search.hover();
  await expect(search).not.toHaveAttribute("title");
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);

  await day.hover();
  await expect(day).not.toHaveAttribute("title");
  await expect(search).toHaveAttribute("title", "종목 검색 (/)");
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(day).toHaveAttribute("title", "일 (D)");

  await search.focus();
  await page.clock.runFor(400);
  await expect(tip).toHaveText("종목 검색");
});

test("단축키가 있는 명령의 툴팁은 이름만 보인다", async ({ page }) => {
  await open(page);
  await searchButton(page).focus();
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveText("종목 검색");
  await expect(tip.locator("kbd")).toHaveCount(0);
});

test("키보드 포커스는 기다리지 않고 툴팁을 띄운다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await searchButton(page).focus();
  await expect(page.getByRole("tooltip")).toHaveText("종목 검색");
});
