import type { Page } from "@playwright/test";
import type { MarketCalendarEvent } from "../src/api/generated/MarketCalendarEvent";
import { serveCalendar } from "./fixtures/calendar-data";
import { expect, test } from "./harness";
import { PHONE } from "./phone";

const main = (page: Page) => page.getByRole("main", { name: "캘린더", exact: true });
const cell = (page: Page, name: string) => main(page).getByRole("group", { name: /월 날짜$/ }).getByRole("button", { name: new RegExp(`^${name}`) });
const side = (page: Page) => main(page).getByRole("complementary", { name: "고른 날의 일정" });
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const drop = (page: Page, day: string, kind: MarketCalendarEvent["kind"]) => cell(page, day).locator(`.cal-dot[data-kind="${kind}"]`);

test.use({ viewport: { width: 1440, height: 900 } });

test("처음에는 다음 중요한 날을 골라 두고, 날을 누르거나 방향키로 옮기면 그날 일정이 옆에 나온다", async ({ page, scenario }) => {
  serveCalendar(scenario);
  await page.goto("/calendar");
  await expect(main(page).getByRole("heading", { level: 2 })).toHaveText("11월2026");
  await expect(main(page)).toContainText("오늘 밤 10시 30분에 미국 10월 소비자물가가 나옵니다");
  await expect(cell(page, "11월 9일 월요일 오늘")).toHaveAttribute("aria-pressed", "true");
  await expect(side(page).getByRole("region", { name: "밤" })).toContainText("미국 10월 소비자물가");

  await cell(page, "11월 12일").click();
  await expect(side(page).getByRole("heading", { level: 3 })).toHaveText("11월 12일");
  await expect(side(page)).toContainText("3일 뒤");
  await expect(side(page).getByRole("region", { name: "장중" })).toContainText("국내 · 한국거래소 · 예상 날짜");
  await expect(page.locator(".cal-pour .cal-dot")).toHaveCount(0);
  await expect(side(page).locator(".cal-dot")).toBeVisible();

  await page.keyboard.press("ArrowDown");
  await expect(cell(page, "11월 19일")).toBeFocused();
  await expect(side(page)).toContainText("FOMC 의사록");
  await page.keyboard.press("ArrowLeft");
  await expect(side(page)).toContainText("일정 없음");
  await button(page, "오늘").click();
  await expect(cell(page, "11월 9일")).toHaveAttribute("aria-pressed", "true");
});

test("종류를 고르면 다른 방울은 사라지고, 달을 넘기면 그 달의 중요한 날을 고른다", async ({ page, scenario }) => {
  serveCalendar(scenario);
  await page.goto("/calendar");
  await expect(drop(page, "11월 10일", "offering")).not.toHaveCSS("transform", /^matrix\(0,/);
  await button(page, "금리").click();
  await expect(drop(page, "11월 10일", "offering")).toHaveCSS("transform", /^matrix\(0,/);
  await button(page, "전체").click();
  await button(page, "중요한 것만").click();
  await expect(cell(page, "11월 12일")).toHaveAccessibleName(/일정 0건$/);

  await button(page, "다음 달").click();
  await expect(main(page).getByRole("heading", { level: 2 })).toHaveText("12월2026");
  await expect(cell(page, "12월 10일")).toHaveAttribute("aria-pressed", "true");
  await expect(side(page)).toContainText("FOMC 기준금리");
  await expect(button(page, "다음 달")).toBeDisabled();
});

test("주로 바꾸면 시간표가 되고 새벽 발표는 전날 밤 칸에 있다", async ({ page, scenario }) => {
  serveCalendar(scenario);
  await page.goto("/calendar");
  await button(page, "주").click();
  await expect(main(page).getByRole("heading", { level: 2 })).toHaveText("11월 9일 ~ 13일2026");
  await expect(main(page).getByRole("group", { name: "11월 9일 밤사이" })).toContainText("미국 10월 소비자물가");
  await expect(main(page).getByText("가나다 청약", { exact: true })).toHaveCount(1);
  await button(page, "다음 주").click();
  await expect(main(page).getByRole("group", { name: "11월 18일 밤사이" })).toContainText("19일 04:00");
  await button(page, "달").click();
  await expect(cell(page, "11월 16일")).toHaveAttribute("aria-pressed", "true");
});

test("동작 줄이기에서는 방울이 날아가지 않고 바로 바뀐다", async ({ page, scenario }) => {
  serveCalendar(scenario);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/calendar");
  await cell(page, "11월 10일").click();
  await expect(side(page)).toContainText("가나다 청약");
  expect(await page.locator(".cal-pour .cal-dot").count()).toBe(0);
});

test("일정을 받지 못하면 다시 시도할 수 있고, 받은 일정이 없으면 알려 준다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/calendar", { status: 404, body: { error: "not_found", message: "없음" } });
  await page.goto("/calendar");
  await expect(main(page).getByRole("alert")).toContainText("일정을 불러오지 못했습니다");
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: null, events: [] } });
  await button(page, "다시 시도").click();
  await expect(main(page)).toContainText("받은 일정이 없습니다");
});

test("로그인 전에도 옆 막대에서 열리고 새로 고쳐도 그대로 있다", async ({ page, scenario }) => {
  serveCalendar(scenario);
  scenario.publicMode.enable(null);
  await page.goto("/");
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "캘린더", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(cell(page, "11월 9일")).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(main(page)).toContainText("미국 10월 소비자물가");
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
});

test("휴대폰에서는 달력 아래에 그날 일정이 이어지고 옆으로 넘치지 않는다", async ({ page, scenario }) => {
  serveCalendar(scenario);
  await page.setViewportSize(PHONE.viewport);
  await page.goto("/calendar");
  await cell(page, "11월 12일").click();
  await expect(side(page)).toContainText("옵션 만기");
  const grid = (await main(page).getByRole("group", { name: /월 날짜$/ }).boundingBox())!;
  expect((await side(page).boundingBox())!.y).toBeGreaterThanOrEqual(grid.y + grid.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
