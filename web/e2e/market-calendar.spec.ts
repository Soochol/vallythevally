import type { Page } from "@playwright/test";
import type { MarketCalendarEvent } from "../src/api/generated/MarketCalendarEvent";
import { section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const calendar = (page: Page) => section(page, "calendar");
const at = (text: string) => ({ kind: "at" as const, at: Date.parse(`${text}:00+09:00`) / 1000 });

const event = (name: string, day: string, timing: MarketCalendarEvent["timing"], rest: Partial<MarketCalendarEvent> = {}): MarketCalendarEvent => ({
  day, timing, name, region: "korea", kind: "indicator", importance: "normal", expected: false, source: "한국은행", ...rest,
});

const EVENTS: MarketCalendarEvent[] = [
  event("9월 국제수지", "2026-11-09", at("2026-11-09T08:00"), { importance: "low" }),
  event("가나다 청약", "2026-11-09", { kind: "through", lastDay: "2026-11-10" }, { kind: "offering", source: "DART" }),
  event("10월 소비자물가", "2026-11-09", at("2026-11-09T22:30"), { region: "us", importance: "high", source: "미국 노동통계국" }),
  event("옵션 만기", "2026-11-12", at("2026-11-12T15:20"), { kind: "closure", expected: true, source: "한국거래소" }),
  event("라마바 신규상장", "2026-11-20", at("2026-11-20T09:00"), { kind: "offering", importance: "high", source: "DART" }),
];

test.use({ viewport: { width: 1440, height: 900 } });

test("다가오는 일정은 오늘부터 다섯 날을 보이고 종류와 기간을 바꾸며 고른 일정의 출처를 알려 준다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: EVENTS } });
  await page.goto("/");
  await calendar(page).scrollIntoViewIfNeeded();

  await expect(calendar(page)).toContainText("오늘 밤 10시 30분에 미국 10월 소비자물가가 나옵니다");
  const days = calendar(page).getByRole("region");
  await expect(days).toHaveCount(5);
  await expect(days.first()).toHaveAccessibleName("9일 월요일 일정");
  await expect(days.first().getByRole("button")).toHaveCount(3);
  await expect(days.first().getByRole("button", { name: /미국.*10월 소비자물가/ })).toContainText(/12시간( \d+분)? 뒤/);
  await expect(calendar(page)).toContainText("11월 9일 (월) 22:30");

  await calendar(page).getByRole("button", { name: /옵션 만기/ }).click();
  await expect(calendar(page)).toContainText("예상 날짜 · 한국거래소");

  await calendar(page).getByRole("button", { name: "공모·상장", exact: true }).click();
  await expect(calendar(page).getByRole("button", { name: /가나다 청약/ })).toBeVisible();
  await expect(calendar(page).getByRole("button", { name: /소비자물가/ })).toHaveCount(0);

  await calendar(page).getByRole("button", { name: "한 달", exact: true }).click();
  await expect(days).toHaveCount(25);
  await calendar(page).getByRole("button", { name: /라마바 신규상장/ }).click();
  await expect(calendar(page)).toContainText("11월 20일 (금) 09:00");
});

test("받은 일정이 없으면 구획을 그리지 않고, 실패하면 다시 시도할 수 있다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(section(page, "river").locator(".rv-plot")).toBeVisible();
  await expect(calendar(page)).toHaveCount(0);

  scenario.reply("/api/market-overview/calendar", { status: 404, body: { error: "not_found", message: "없음" } });
  await page.reload();
  await expect(calendar(page).getByRole("alert")).toContainText("일정을 불러오지 못했습니다");
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: EVENTS } });
  await calendar(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(calendar(page).getByRole("region")).toHaveCount(5);
});

test("한 달을 끝까지 내려 본 뒤 기간이나 종류를 바꿔도 고르던 단추가 제자리에 있다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: EVENTS } });
  await page.goto("/");
  await calendar(page).scrollIntoViewIfNeeded();
  const month = calendar(page).getByRole("button", { name: "한 달", exact: true });
  await month.click();
  await expect(calendar(page).getByRole("region")).toHaveCount(25);
  await page.mouse.move(720, 600);
  await page.mouse.wheel(0, 5000);
  await expect(calendar(page).getByText("한국은행").or(calendar(page).getByText("미국 노동통계국"))).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.locator(".page-stage").evaluate((stage) => stage.scrollHeight - stage.clientHeight - stage.scrollTop)).toBeLessThan(2);
  const top = async () => Math.round((await month.boundingBox())!.y);
  const before = await top();

  await calendar(page).getByRole("button", { name: "다섯 날", exact: true }).click();
  await expect(calendar(page).getByRole("region")).toHaveCount(5);
  expect(await top()).toBe(before);

  await calendar(page).getByRole("button", { name: "공모·상장", exact: true }).click();
  await expect(calendar(page).getByRole("button", { name: /소비자물가/ })).toHaveCount(0);
  expect(await top()).toBe(before);

  await month.click();
  await expect(calendar(page).getByRole("region")).toHaveCount(25);
  expect(await top()).toBe(before);
});
