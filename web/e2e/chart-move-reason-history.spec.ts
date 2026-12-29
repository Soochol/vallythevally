import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { MoveReasons } from "../src/api/generated/MoveReasons";
import { chartHead } from "./chart-head";
import { cell, expect, openChart, pickChartPeriod, type Scenario, test } from "./harness";
import { historyDay, historyRequests, isMoveReasonHistory, listRequests, movedOn, serveMoveReasonHistory, tradingDates } from "./move-reason-data";
import { openSystemSettings } from "./system-menu";

const CODE = "005930";
const SCREENS = path.resolve("../target/ux-screens");

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-11-09T10:30:00+09:00"));
});

const card = (page: Page) => page.getByTestId("move-reason-card");
const badge = (page: Page) => chartHead(page).getByTestId("move-reason-badge");
const days = (page: Page) => card(page).getByTestId("move-reason-day");
const list = (page: Page) => card(page).getByTestId("move-reason-history");
const shownReasons = (page: Page) => card(page).getByTestId("move-reason-row");
const emptyDay = (page: Page) => card(page).getByTestId("move-reason-empty-day");
const jumpChip = (page: Page) => page.locator("[data-jump-chip]");

async function shot(page: Page, name: string): Promise<void> {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

async function switchTheme(page: Page, theme: "dark" | "light"): Promise<void> {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dialog.getByRole("tab", { name: /^화면/ }).click();
  await dialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: theme === "light" ? "화이트" : "다크", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

const monthDay = (date: string) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;

const heightOf = (locator: Locator) => locator.evaluate((element: HTMLElement) => element.offsetHeight);

const settle = (locator: Locator) => expect.poll(() => locator.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);

function riseToday(scenario: Scenario): void {
  const since = Date.parse("2026-11-09T09:41:00+09:00") / 1000;
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/move-reason`, {
    body: { symbol: CODE, direction: "up", items: [{ since, detail: { kind: "news", reason: "오늘의 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "" } }] } satisfies MoveReasons,
  });
}

function serveDays(scenario: Scenario, count: number): string[] {
  const dates = tradingDates(scenario, CODE, count);
  serveMoveReasonHistory(scenario, dates.map((date, index) => historyDay(date, index % 2 === 0 ? "down" : "up")));
  return dates;
}

async function expectBadge(page: Page, direction: "up" | "down" | null): Promise<void> {
  await expect(badge(page)).toHaveText("왜 움직였지?");
  if (direction === null) await expect(badge(page)).not.toHaveAttribute("data-direction");
  else await expect(badge(page)).toHaveAttribute("data-direction", direction);
}

async function openCard(page: Page): Promise<void> {
  await badge(page).click();
  await expect(card(page)).toBeVisible();
  await settle(card(page));
}

async function open(page: Page): Promise<void> {
  await openChart(page, `/chart?symbol=${CODE}`);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
}

async function pickOnCalendar(page: Page, date: string): Promise<void> {
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+Shift+KeyG");
  const calendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
  await calendar.locator(`[data-date="${date}"]`).click();
  await expect(calendar).toBeHidden();
}

for (const theme of ["dark", "light"] as const) {
  test(`오늘 이유 아래에 지난 이유가 최근 날짜부터 날짜·최대 등락률·대표 이유로 보인다: ${theme}`, async ({ page, scenario }) => {
    riseToday(scenario);
    const [first, second] = serveDays(scenario, 2);
    await open(page);
    await switchTheme(page, theme);
    await openCard(page);

    await expect(shownReasons(page)).toContainText(["오늘의 공급 계약"]);
    await expect(card(page).getByRole("region", { name: "지난 이유" })).toBeVisible();
    await expect(days(page)).toHaveText([
      new RegExp(`${monthDay(first!)}.*최대 −6\\.20%.*${first} 이유`),
      new RegExp(`${monthDay(second!)}.*최대 \\+8\\.40%.*${second} 이유`),
    ]);
    await shot(page, `move-reason-history-${theme}.png`);
    await days(page).first().click();
    await expect(jumpChip(page)).toBeVisible();
    await expect(shownReasons(page)).toContainText([`${first} 이유`]);
    await settle(card(page));
    await shot(page, `move-reason-picked-${theme}.png`);
  });
}

test("이틀치 목록은 두 줄 높이이고 스크롤 없이 다 보인다", async ({ page, scenario }) => {
  riseToday(scenario);
  serveDays(scenario, 2);
  await open(page);
  await openCard(page);
  await expect(days(page)).toHaveCount(2);

  const row = await heightOf(days(page).first());
  expect(await heightOf(list(page))).toBeCloseTo(row * 2, 0);
  expect(await list(page).evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
});

test("마흔 날 목록은 다섯 줄만 보이고 목록을 스크롤해도 위쪽 이유는 움직이지 않는다", async ({ page, scenario }) => {
  riseToday(scenario);
  serveDays(scenario, 40);
  await open(page);
  await openCard(page);
  await expect(days(page)).toHaveCount(30);

  const row = await heightOf(days(page).first());
  expect(await heightOf(list(page))).toBeCloseTo(row * 5, 0);
  const before = await shownReasons(page).boundingBox();
  await list(page).hover();
  await page.mouse.wheel(0, row * 3);
  await expect.poll(() => list(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await shownReasons(page).boundingBox()).toEqual(before);
});

test("낮은 화면에서는 위쪽 이유를 두고 목록이 먼저 줄어든다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  riseToday(scenario);
  serveDays(scenario, 10);
  await open(page);
  await openCard(page);
  await expect(days(page)).toHaveCount(10);

  const row = await heightOf(days(page).first());
  expect(await heightOf(list(page))).toBeLessThan(row * 5);
  await expect(shownReasons(page)).toBeInViewport({ ratio: 1 });
  const box = await card(page).boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(420);
});

test("목록 끝에 닿으면 30일 앞을 이어 받고 더 없으면 다시 묻지 않는다", async ({ page, scenario }) => {
  const dates = serveDays(scenario, 40);
  riseToday(scenario);
  await open(page);
  await openCard(page);
  await expect(days(page)).toHaveCount(30);
  expect(listRequests(scenario)).toHaveLength(1);

  await list(page).evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(days(page)).toHaveCount(40);
  expect(listRequests(scenario).map((url) => url.searchParams.get("before"))).toEqual([null, dates[29]!.replaceAll("-", "")]);

  await list(page).evaluate((element) => element.scrollTo(0, 0));
  const reachedEnd = list(page).evaluate((element) => new Promise<void>((resolve) => {
    element.addEventListener("scroll", () => requestAnimationFrame(() => resolve()), { once: true });
    element.scrollTo(0, element.scrollHeight);
  }));
  await reachedEnd;
  expect(listRequests(scenario)).toHaveLength(2);
});

test("날짜를 누르면 차트가 그날로 가고 카드 위쪽이 바뀌며 고른 줄과 스크롤 자리가 남는다", async ({ page, scenario }) => {
  riseToday(scenario);
  const dates = serveDays(scenario, 12);
  await open(page);
  await openCard(page);
  await list(page).evaluate((element) => element.scrollTo(0, 120));
  const target = dates[4]!;
  await days(page).nth(4).scrollIntoViewIfNeeded();
  const scrolled = await list(page).evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(0);

  await days(page).nth(4).click();

  await expect(jumpChip(page)).toHaveAttribute("aria-label", new RegExp(target));
  await expect(card(page).locator(".pop-frame-aside")).toHaveText(`${monthDay(target)} 내림`);
  await expect(shownReasons(page)).toContainText([`${target} 이유`]);
  await expect(days(page).nth(4)).toHaveAttribute("aria-current", "date");
  expect(await list(page).evaluate((element) => element.scrollTop)).toBe(scrolled);
  await expectBadge(page, "down");
  expect(historyRequests(scenario).filter((url) => url.searchParams.get("limit") === "1")).toEqual([]);
});

test("카드를 연 채 실시간을 한 번 누르면 오늘 이유로 돌아온다", async ({ page, scenario }) => {
  riseToday(scenario);
  serveDays(scenario, 3);
  await open(page);
  await openCard(page);
  await days(page).first().click();
  await expect(jumpChip(page)).toBeVisible();

  await page.getByRole("button", { name: "실시간으로 복귀" }).click();

  await expect(jumpChip(page)).toHaveCount(0);
  await expect(card(page)).toBeVisible();
  await expect(shownReasons(page)).toContainText(["오늘의 공급 계약"]);
  await expect(card(page).locator("[aria-current]")).toHaveCount(0);
});

test("오늘 이유가 없는 종목은 실시간으로 돌아오면 오늘 줄이 비고 목록 자리는 남는다", async ({ page, scenario }) => {
  serveDays(scenario, 12);
  await open(page);
  await openCard(page);
  await days(page).nth(4).click();
  await expectBadge(page, "down");
  const scrolled = await list(page).evaluate((element) => element.scrollTop);

  await page.getByRole("button", { name: "실시간으로 복귀" }).click();

  await expectBadge(page, null);
  await expect(emptyDay(page)).toHaveText("오늘없음");
  await expect(shownReasons(page)).toHaveCount(0);
  await expect(days(page)).toHaveCount(12);
  expect(await list(page).evaluate((element) => element.scrollTop)).toBe(scrolled);
});

test("과거 날짜를 보는 차트는 그날 이유가 있으면 그날 방향의 뱃지를 보인다", async ({ page, scenario }) => {
  riseToday(scenario);
  const dates = serveDays(scenario, 5);
  await open(page);
  await expectBadge(page, "up");

  await pickOnCalendar(page, dates[2]!);

  await expectBadge(page, "down");
  await openCard(page);
  await expect(shownReasons(page)).toContainText([`${dates[2]} 이유`]);
});

test("과거 날짜에 이유가 없으면 회색 뱃지와 비어 있는 그날 줄을 보인다", async ({ page, scenario }) => {
  riseToday(scenario);
  const dates = tradingDates(scenario, CODE, 5);
  serveMoveReasonHistory(scenario, [historyDay(dates[0]!, "up")]);
  await open(page);
  await expectBadge(page, "up");

  await pickOnCalendar(page, dates[2]!);

  await expect(jumpChip(page)).toBeVisible();
  await expectBadge(page, null);
  await openCard(page);
  await expect(emptyDay(page)).toHaveText(`${monthDay(dates[2]!)}없음`);
  await expect(days(page)).toHaveCount(1);
});

test("오르내림이 다 있는 날은 더 크게 움직인 쪽을 뱃지와 목록에 보인다", async ({ page, scenario }) => {
  riseToday(scenario);
  const [date] = tradingDates(scenario, CODE, 1);
  serveMoveReasonHistory(scenario, [{ date: date!, moves: [movedOn(date!, "up", "장 초반 계약", 4.1), movedOn(date!, "down", "오후 증자", -9.3)] }]);
  await open(page);
  await openCard(page);
  await expect(days(page)).toHaveText([/최대 −9\.30%.*오후 증자/]);

  await days(page).first().click();

  await expectBadge(page, "down");
  await expect(badge(page)).toHaveAccessibleName(`왜 움직였지? ${monthDay(date!)} 내림`);
});

test("지난 이유가 없는 종목의 카드는 목록과 구분선 없이 받기 전과 높이가 같다", async ({ page, scenario }) => {
  riseToday(scenario);
  const held = scenario.hold(isMoveReasonHistory);
  await open(page);
  await openCard(page);
  await held.received;
  const waiting = await heightOf(card(page));
  const answered = page.waitForResponse((response) => isMoveReasonHistory(new URL(response.url())));
  held.reply({ body: { symbol: CODE, days: [] } });
  await answered;

  await expect(card(page).getByRole("region", { name: "지난 이유" })).toHaveCount(0);
  await expect(card(page)).not.toContainText("지난 이유");
  expect(await heightOf(card(page))).toBe(waiting);
});

test("이력만 받지 못해도 오늘 이유는 그대로 보인다", async ({ page, scenario }) => {
  riseToday(scenario);
  scenario.on(isMoveReasonHistory, () => ({ status: 500, body: { error: { code: "internal", message: "이력을 읽지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await open(page);
  const answered = page.waitForResponse((response) => isMoveReasonHistory(new URL(response.url())));
  await openCard(page);
  await answered;

  await expect(card(page)).toHaveAccessibleName("왜 움직였지?");
  await expect(shownReasons(page)).toContainText(["오늘의 공급 계약"]);
  await expect(card(page).getByRole("region", { name: "지난 이유" })).toHaveCount(0);
});

test("오늘 이유가 없으면 회색 뱃지가 남고 카드는 오늘을 비운 채 지난 날짜만 보인다", async ({ page, scenario }) => {
  serveDays(scenario, 3);
  await open(page);
  await expectBadge(page, null);

  await openCard(page);

  await expect(card(page)).toHaveAccessibleName("왜 움직였지?");
  await expect(emptyDay(page)).toHaveText("오늘없음");
  await expect(card(page).locator(".pop-frame-aside")).toHaveCount(0);
  await expect(days(page)).toHaveCount(3);
  await shot(page, "move-reason-empty-today.png");
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(badge(page)).toBeFocused();
});

test("오늘 이유도 지난 이유도 없으면 뱃지를 눌러 없다는 안내를 본다", async ({ page, scenario }) => {
  serveMoveReasonHistory(scenario, []);
  await open(page);
  await openCard(page);
  await expect(emptyDay(page)).toHaveText("오늘없음");
  await expect(card(page)).toContainText("지난 이유가 없습니다");
});

test("오늘 이유를 받지 못하면 없다고 하지 않고 지난 이유는 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/move-reason`, () => ({ status: 500, body: { error: { code: "internal", message: "이유를 읽지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  serveDays(scenario, 3);
  await open(page);
  await openCard(page);
  await expect(emptyDay(page)).toHaveText("오늘받지 못함", { timeout: 15_000 });
  await expect(days(page)).toHaveCount(3);
});

test("등락 이유를 기록하지 않는 ETF 차트에는 뱃지가 없다", async ({ page, scenario }) => {
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } });
  await open(page);
  await expect(chartHead(page)).toContainText("KODEX 200");
  await expect(badge(page)).toHaveCount(0);
});

test("키보드로 연 카드는 Enter를 한 번 더 눌러도 차트를 옮기지 않고 Tab으로 날짜에 닿는다", async ({ page, scenario }) => {
  riseToday(scenario);
  const dates = serveDays(scenario, 5);
  await open(page);
  await openCard(page);
  await expect(days(page)).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await badge(page).focus();

  await page.keyboard.press("Enter");
  await expect(card(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(days(page).first()).toBeFocused();
  await expect(jumpChip(page)).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(jumpChip(page)).toHaveAttribute("aria-label", new RegExp(dates[0]!));
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(badge(page)).toBeFocused();
});

test("올려서 연 카드는 오늘 이유가 끝나면 회색 뱃지와 함께 오늘 줄만 빈다", async ({ page, scenario }) => {
  await page.clock.install({ time: new Date("2026-11-09T10:30:00+09:00") });
  riseToday(scenario);
  serveDays(scenario, 5);
  await open(page);
  await badge(page).hover();
  await expect(card(page)).toBeVisible();

  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/move-reason`, { body: { symbol: CODE, direction: null, items: [] } satisfies MoveReasons });
  await page.clock.fastForward(61_000);

  await expectBadge(page, null);
  await expect(emptyDay(page)).toHaveText("오늘없음");
  await expect(days(page)).toHaveCount(5);
});

test("봉을 받는 중에 누른 날짜는 봉이 온 뒤 그날로 간다", async ({ page, scenario }) => {
  riseToday(scenario);
  const dates = serveDays(scenario, 5);
  const bars = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE);
  await page.goto(`/chart?symbol=${CODE}`);
  await bars.received;
  await openCard(page);

  await days(page).nth(2).click();
  bars.reply({ body: scenario.market.page({ symbol: CODE, period: "D" }) });

  await expect(jumpChip(page)).toHaveAttribute("aria-label", new RegExp(dates[2]!));
  await expect(days(page).nth(2)).toHaveAttribute("aria-current", "date");
  await expect(shownReasons(page)).toContainText([`${dates[2]} 이유`]);
});

test("주봉에서 날짜를 누르면 카드 위쪽이 그날 이유를 보인다", async ({ page, scenario }) => {
  riseToday(scenario);
  const dates = serveDays(scenario, 8);
  await open(page);
  await pickChartPeriod(page, "주");
  await openCard(page);

  await days(page).nth(6).click();

  await expect(shownReasons(page)).toContainText([`${dates[6]} 이유`]);
  await expect(days(page).nth(6)).toHaveAttribute("aria-current", "date");
  await expect(card(page).locator(".pop-frame-aside")).toHaveText(`${monthDay(dates[6]!)} 내림`);
});
