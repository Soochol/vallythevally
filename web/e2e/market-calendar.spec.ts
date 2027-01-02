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

test("다가오는 일정은 오늘부터 다섯 날을 보이고 종류를 고르며 고른 일정의 출처를 알려 준다", async ({ page, scenario }) => {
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

  await calendar(page).getByRole("link", { name: "캘린더 열기", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("main", { name: "캘린더", exact: true })).toBeVisible();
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

const companies = Array.from({ length: 20 }, (_, index) => `회사${String(index + 1).padStart(2, "0")}`);
const busyDay: MarketCalendarEvent[] = [
  event("금통위 기준금리", "2026-11-09", at("2026-11-09T09:50"), { kind: "rate", importance: "high" }),
  event("FOMC 기준금리", "2026-11-09", at("2026-11-09T23:00"), { kind: "rate", region: "us", importance: "high", source: "미국 연방준비제도" }),
  event("9월 국제수지", "2026-11-09", at("2026-11-09T08:00"), { importance: "low" }),
  event("10월 소비자물가", "2026-11-09", at("2026-11-09T22:30"), { region: "us", importance: "high", source: "미국 노동통계국" }),
  ...companies.toReversed().map((company) =>
    event(`${company} 실적`, "2026-11-09", { kind: "undecided" }, {
      kind: "earnings", importance: "low", expected: true, source: "DART", marketCapMillionWon: 1_000_000 - Number(company.slice(2)),
    })),
  event("애플 실적", "2026-11-10", at("2026-11-10T06:00"), { kind: "earnings", region: "us", source: "야후 파이낸스", marketCapMillionWon: 5_000_000 }),
];
const alwaysShown = [/금통위 기준금리/, /FOMC 기준금리/, /9월 국제수지/, /10월 소비자물가/];

test("실적을 고르면 실적만 보이고 고른 일정의 출처와 예상·확정을 알려 준다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: busyDay } });
  await page.goto("/");
  await calendar(page).scrollIntoViewIfNeeded();
  await calendar(page).getByRole("button", { name: "실적", exact: true }).click();

  await expect(calendar(page).getByRole("button", { name: /기준금리|국제수지|소비자물가/ })).toHaveCount(0);
  await calendar(page).getByRole("button", { name: /회사01 실적/ }).click();
  await expect(calendar(page)).toContainText("예상 날짜 · DART");
  await calendar(page).getByRole("button", { name: /애플 실적/ }).click();
  await expect(calendar(page)).toContainText("확정 · 야후 파이낸스");
});

test("하루 실적 20건은 큰 회사부터 일부만 보이고 건수 단추로 펼치고 접는다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: busyDay } });
  await page.goto("/");
  await calendar(page).scrollIntoViewIfNeeded();
  const day = calendar(page).getByRole("region", { name: "9일 월요일 일정", exact: true });
  const earnings = day.getByRole("button", { name: /회사\d\d 실적/ });
  const expectEvents = async (count: number) => {
    await expect(earnings).toHaveText(companies.slice(0, count).map((company) => new RegExp(`${company} 실적`)));
    for (const name of alwaysShown) await expect(day.getByRole("button", { name })).toBeVisible();
  };

  await expectEvents(5);
  await calendar(page).screenshot({ path: test.info().outputPath("calendar-days.png"), animations: "disabled" });

  const more = day.getByRole("button", { name: "실적 15건 더 보기", exact: true });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expectEvents(20);

  const fold = day.getByRole("button", { name: "실적 접기", exact: true });
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await fold.click();
  await expectEvents(5);
});

test("끝까지 내려 실적을 접어 구획이 짧아져도 누른 단추가 제자리에 있다", async ({ page, scenario }) => {
  scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: busyDay } });
  await page.goto("/");
  await calendar(page).scrollIntoViewIfNeeded();
  const day = calendar(page).getByRole("region", { name: "9일 월요일 일정", exact: true });
  await day.getByRole("button", { name: "실적 15건 더 보기", exact: true }).click();
  await page.mouse.move(720, 600);
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => page.locator(".page-stage").evaluate((stage) => stage.scrollHeight - stage.clientHeight - stage.scrollTop)).toBeLessThan(2);
  const button = day.getByRole("button", { name: /^실적 (접기|15건 더 보기)$/ });
  await expect(button).toBeInViewport({ ratio: 1 });
  const top = async () => Math.round((await button.boundingBox())!.y);
  const before = await top();

  await button.click();
  await expect(button).toHaveAccessibleName("실적 15건 더 보기");
  expect(await top()).toBe(before);
});

test.describe("휴대폰 폭의 로그아웃 홈", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("일정 제목은 한 줄이고 캘린더로 가는 단추는 그 오른쪽에 있다", async ({ page, scenario }) => {
    scenario.reply("/api/market-overview/calendar", { body: { updatedAt: scenario.now / 1000, events: EVENTS } });
    scenario.publicMode.enable(null);
    await page.goto("/");
    await calendar(page).scrollIntoViewIfNeeded();
    const title = (await calendar(page).getByRole("heading", { name: "다가오는 일정" }).boundingBox())!;
    const more = (await calendar(page).getByRole("link", { name: "캘린더 열기", exact: true }).boundingBox())!;
    expect(title.height).toBeLessThan(40);
    expect(Math.abs(title.y + title.height / 2 - (more.y + more.height / 2))).toBeLessThan(8);
    expect(more.x).toBeGreaterThan(title.x);
  });
});
