import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerFunnel } from "../src/api/generated/ScreenerFunnel";
import { defaultHistoryResult, readyStatus, resultRows } from "./fixtures/screener";
import { cell, expect, pollSaved, test } from "./screener-harness";
import { openScreener, panel, results } from "./screener-page";

const SCREEN: Screen = {
  id: "rows",
  name: "신고가에 거래대금",
  markets: [],
  exclude: ["etf"],
  conditions: [
    { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
    { kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 50_000_000_000, max: null },
    { kind: "change", period: "D", recentBars: 1, back: 1, minPct: 3, maxPct: null },
  ],
};
const FUNNEL: ScreenerFunnel = {
  steps: [
    { first: 0, last: 0, count: 214, without: 9, near: [{ symbol: "110060", name: "가상지수", close: 51_000, changeRate: 4.2, latestBarDate: "2026-11-06", tradedMillionWon: 92_000 }] },
    { first: 1, last: 1, count: 31, without: 12, near: [{ symbol: "110070", name: "가상리츠", close: 53_000, changeRate: 3.4, latestBarDate: "2026-11-06", tradedMillionWon: 41_000 }] },
    { first: 2, last: 2, count: 3, without: 31, near: [{ symbol: "110080", name: "가상기업인수목적1호", close: 52_500, changeRate: 1.8, latestBarDate: "2026-11-06", tradedMillionWon: 63_000 }] },
  ],
};
const FOUND = resultRows([["110010", "가상전자", "당일"], ["110030", "가상분할", "당일"], ["110050", "가상관리", "당일"]]);
const DAYS = ["2026-11-06", "2026-11-05", "2026-11-04", "2026-11-03", "2026-10-30", "2026-10-29"];
const PAST = defaultHistoryResult(
  DAYS.flatMap((day, at) => ["110010", "110030", "110050", "110040"].slice(at % 2).map((symbol, order) => ({ symbol, name: `가상${symbol.slice(-3)}`, day, close: 50_000 + order * 700, changeRate: 3 + order, tradedMillionWon: 60_000 }))),
  { days: [...DAYS.map((day, at) => ({ day, count: 4 - (at % 2) })), { day: "2026-10-28", count: 0 }].reverse() },
);

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: layout.windows.map((held) => (held.kind === "chart" || held.kind === "screener" ? { ...held, link: "a" } : held)) });
  scenario.documents.saveScreens({ screens: [SCREEN], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(FOUND);
  screener.showFunnel(FUNNEL);
  screener.showHistory(PAST);
  await page.goto("/chart");
  await openScreener(page);
  await expect(results(page).locator("tr[data-code]")).toHaveCount(3);
});

const conditionRows = (page: Page) => panel(page).getByRole("list", { name: "찾는 조건" }).getByRole("listitem");
const counts = (page: Page) => panel(page).getByTitle(/^이 조건까지 검색된/);
const number = (page: Page, name: string) => panel(page).getByRole("textbox", { name, exact: true });
const searchedWith = (page: Page) => page.waitForRequest((request) => new URL(request.url()).pathname === "/api/screener/live");

async function shot(page: Page, name: string) {
  const dir = process.env.VALLY_SHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await expect(panel(page).locator("[data-day-picture]").first()).toBeVisible();
  await page.mouse.move(2, 2);
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

test("조건 줄은 남는 종목 수를 적고, 숫자를 치면 저장하지 않아도 다시 찾는다", async ({ scenario, page }) => {
  await expect(conditionRows(page)).toHaveCount(3);
  await expect(counts(page)).toHaveText(["214종목", "31종목", "3종목"]);
  await expect(panel(page).locator("[data-day-picture]")).toHaveCount(3);
  await expect.poll(() => panel(page).locator("[data-day-picture]").first().boundingBox()).toMatchObject({ width: 64, height: 32 });
  await panel(page).evaluate((element) => { element.style.width = "274px"; });
  await expect(panel(page).locator("[data-day-picture]")).toHaveCount(3);
  await expect.poll(async () => (await panel(page).locator("[data-day-picture]").first().boundingBox())!.width).toBeLessThan(64);
  expect((await panel(page).locator("[data-day-picture]").first().boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await shot(page, "rows-narrow");
  await panel(page).evaluate((element) => { element.style.width = ""; });
  await shot(page, "rows-today");

  const days = number(page, "1번 조건 신고가 기간");
  await days.click();
  await expect.poll(() => days.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart!, input.selectionEnd!))).toBe("60");
  const searching = searchedWith(page);
  await page.keyboard.type("120");
  expect((await searching).postDataJSON().screen.conditions[0]).toMatchObject({ kind: "new_high", n: 120 });
  await page.keyboard.press("Tab");
  await expect(panel(page).locator('[data-row-number="min"]')).toBeFocused();
  await expect(panel(page).getByRole("button", { name: "저장", exact: true })).toBeVisible();
  expect(scenario.documents.screens().screens[0]!.conditions[0]).toMatchObject({ n: 60 });
});

test("조건을 잠시 끄면 그 조건 없이 찾고 켜면 되돌아오며, 빼면 남는 수를 미리 보인다", async ({ page }) => {
  const second = conditionRows(page).nth(1);
  await second.hover();
  await expect(second.getByRole("button", { name: /빼기$/ })).toHaveText("빼면 12");

  const without = searchedWith(page);
  await second.getByRole("button", { name: /잠시 끄기$/ }).click();
  expect((await without).postDataJSON().screen.conditions).toHaveLength(2);
  await expect(conditionRows(page)).toHaveCount(3);
  await expect(panel(page).getByRole("button", { name: "저장", exact: true })).toHaveCount(0);

  await second.getByRole("button", { name: /켜기$/ }).click();
  await expect(second.getByRole("button", { name: /잠시 끄기$/ })).toBeVisible();
  await second.getByRole("button", { name: /빼기$/ }).click();
  await expect(conditionRows(page)).toHaveCount(2);
});

test("조건 더하기는 조건 목록을 열고 고른 조건의 숫자로 커서를 옮긴다", async ({ page }) => {
  await panel(page).getByRole("button", { name: "조건 더하기", exact: true }).click();
  const list = page.getByRole("dialog", { name: "조건 추가", exact: true });
  await shot(page, "rows-add");
  await list.getByRole("textbox", { name: "조건 종류 검색", exact: true }).fill("거래 급증");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(conditionRows(page)).toHaveCount(4);
  await expect(conditionRows(page).nth(3).locator("input:focus")).toHaveCount(1);
});

test("한 조건만 모자란 종목은 접혀 있다가 펼치면 모자란 값과 기준을 보인다", async ({ page }) => {
  const near = panel(page).getByRole("region", { name: "한 조건만 모자란 종목" });
  await expect(near.getByRole("button")).toHaveText("한 조건만 모자란 종목43");
  await near.getByRole("button").click();
  await expect(near.locator("[data-near-code]")).toHaveCount(3);
  await expect(near.locator('[data-near-code="110080"] .near-value')).toHaveText("+1.80%기준 3% 이상");
  await expect(near.locator('[data-near-code="110070"] .near-value')).toHaveText("410억기준 500억 이상");
  await shot(page, "rows-near");
  await near.locator('[data-near-code="110080"]').click();
  await expect(cell(page)).toHaveAttribute("aria-label", /가상기업인수목적1호/);
});

test("창이 낮으면 조건 줄은 접힌 채 시작하고 누르면 펼쳐진다", async ({ page }) => {
  await expect(conditionRows(page).first().getByRole("textbox")).toBeVisible();
  await panel(page).evaluate((aside) => {
    const target = aside as HTMLElement;
    target.style.flex = "none";
    target.style.height = "274px";
  });
  await expect(panel(page).getByRole("button", { name: "펼치기", exact: true })).toBeVisible();
  await panel(page).getByRole("button", { name: "펼치기", exact: true }).click();
  await expect(conditionRows(page).first().getByRole("textbox")).toBeVisible();
});

test("과거 막대를 누르면 목록이 그날로 가고, 날짜 머리는 위에 붙어 있다", async ({ page, screener }) => {
  await page.getByRole("radiogroup", { name: "조건검색 기준" }).getByRole("radio", { name: "과거" }).click();
  await pollSaved(() => screener.historyRequests().length).toBe(1);
  const strip = panel(page).getByRole("slider", { name: "검색된 날" });
  await expect(strip).toHaveAttribute("aria-valuetext", "11월 6일 (금) 4종목");
  await shot(page, "rows-past");

  const box = (await strip.boundingBox())!;
  await page.mouse.move(box.x + (box.width * 3.5) / 7, box.y + 12);
  await expect(page.locator(".tip-drop")).toHaveText("11월 3일 (화) 3종목");
  await page.mouse.click(box.x + (box.width * 3.5) / 7, box.y + 12);
  await expect(strip).toHaveAttribute("aria-valuetext", "11월 3일 (화) 3종목");
  await expect(panel(page).locator(".past-day-now")).toHaveText("11월 3일 (화)3종목");

  await panel(page).locator('tr[data-row-key="110030@2026-11-03"]').click();
  await expect(strip.locator("[data-marked-day]")).toHaveCount(6);
  await expect(cell(page)).toHaveAttribute("aria-label", /가상분할/);
  await shot(page, "rows-past-day");
});

test("종목을 우클릭해 걸린 날을 열면 과거에서 그 종목이 골라진다", async ({ page }) => {
  await results(page).locator('tr[data-code="110030"]').click({ button: "right" });
  await page.getByRole("menu", { name: "가상분할 행 동작" }).getByRole("menuitem", { name: "이 종목이 걸린 날 보기" }).click();
  await expect(panel(page).locator('tr[data-row-key="110030@2026-11-06"]')).toHaveAttribute("aria-selected", "true");
});
