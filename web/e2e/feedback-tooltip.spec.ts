import type { Page } from "@playwright/test";
import { cell, expect, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const AWAY = { x: 700, y: 450 };

async function open(page: Page) {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const searchButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "종목·지표·명령 찾기", exact: true });
const quarterButton = (page: Page) => page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "분기", exact: true });

test("툴팁이 닫힌 직후 옆 단추로 옮기면 80ms 만에 뜨고 쉬었다 오르면 다시 400ms를 기다린다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const tip = page.getByRole("tooltip");

  await searchButton(page).hover();
  await page.clock.runFor(400);
  await expect(tip).toHaveText("종목 검색/");

  await quarterButton(page).hover();
  await page.clock.runFor(79);
  await expect(tip).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(tip).toHaveText("분기");

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(tip).toHaveCount(0);
  await page.clock.runFor(700);
  await searchButton(page).hover();
  await page.clock.runFor(80);
  await expect(tip).toHaveCount(0);
  await page.clock.runFor(320);
  await expect(tip).toHaveText("종목 검색/");
});

test("단축키가 있는 명령의 툴팁은 이름 옆에 키 칩을 붙인다", async ({ page }) => {
  await open(page);
  await searchButton(page).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip.locator("kbd")).toHaveText("/");
});

test("키보드 포커스는 기다리지 않고 툴팁을 띄운다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await searchButton(page).focus();
  await expect(page.getByRole("tooltip")).toHaveText("종목 검색/");
});
