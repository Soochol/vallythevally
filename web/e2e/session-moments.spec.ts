import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import { expect, test, type Scenario } from "./harness";

const quote = (symbol: string, price: number, changeRate: number): Quote => ({ symbol, price, change: Math.round(price * changeRate / 100), changeRate, volume: 1_000_000, t: 1794186000, source: "realtime", venue: "combined" });
const note = (page: Page) => page.getByTestId("session-note");
const chip = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByTestId("topbar-clock");

async function pauseClock(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 3000));
}

const fullTime = async (page: Page): Promise<string> => /\d\d:\d\d:\d\d/.exec((await chip(page).getAttribute("title")) ?? "")![0];
const expectTime = (page: Page, time: string) => expect(chip(page)).toHaveAttribute("title", new RegExp(`^KST ${time} `));
const secondsOf = (text: string): number => {
  const [h, m, sec] = text.split(":").map(Number);
  return h! * 3600 + m! * 60 + sec!;
};

async function shownSeconds(page: Page): Promise<number> {
  return secondsOf(await fullTime(page));
}

async function advanceTo(page: Page, target: string) {
  const delta = secondsOf(target) - (await shownSeconds(page));
  await page.clock.runFor(delta * 1000);
  await expectTime(page, target);
}

async function advanceBy(page: Page, seconds: number) {
  const target = (await shownSeconds(page)) + seconds;
  await page.clock.runFor(seconds * 1000);
  await expectTime(page, new Date(target * 1000).toISOString().slice(11, 19));
}

const noteBlocksPointer = (page: Page) =>
  note(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });

const sessionLabelColor = (page: Page) => chip(page).locator(".topbar-clock-session").evaluate((element) => getComputedStyle(element).color);

const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

function watch(scenario: Scenario, symbols: string[], quotes: Quote[]) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => i === 0 ? { ...list, symbols } : list), revision: current.revision + 1 });
  scenario.reply("/api/quotes", { body: quotes });
}

test.describe("장 시작 08:59:40", () => {
  test.use({ clockStart: "20261109085940", viewport: { width: 1440, height: 900 } });

  test("정규장까지 숫자를 세고 09:00:00에 장 시작 안내를 1.5초 보인 뒤 거둔다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await pauseClock(page);
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("장전 동시호가");
    await expect(note(page)).toHaveCount(0);
    await advanceTo(page, "08:59:50");
    await expect(note(page)).toHaveText("정규장까지 10");
    await expect(note(page)).toHaveAttribute("data-moment", "countdown");
    await expect.poll(() => noteBlocksPointer(page)).toBe(false);

    await advanceTo(page, "08:59:59");
    await expect(note(page)).toHaveText("정규장까지 1");

    await advanceBy(page, 1);
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("정규장");
    await expect(note(page)).toHaveText("정규장 시작");
    await expect(note(page)).toHaveAttribute("data-moment", "regular-open");

    await advanceBy(page, 2);
    await expect(note(page)).toHaveCount(0);
  });

  test("움직임 줄이기에서도 같은 안내가 나온다", async ({ page, scenario }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await pauseClock(page);
    await advanceTo(page, "08:59:55");
    await expect(note(page)).toHaveAttribute("data-moment", "countdown");
    await advanceTo(page, "09:00:00");
    await expect(note(page)).toHaveText("정규장 시작");
  });
});

test.describe("동시호가 진입", () => {
  test.use({ clockStart: "20261109084945", viewport: { width: 1440, height: 900 } });

  test("08:50:00에 예상체결가 안내를 3초 보인 뒤 거둔다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await pauseClock(page);
    await expect(note(page)).toHaveCount(0);
    await advanceTo(page, "08:50:00");
    await expect(note(page)).toHaveText("동시호가 · 예상체결가로 보입니다");
    await expect.poll(() => sessionLabelColor(page)).toBe(await tokenColor(page, "--text-2"));
    await advanceBy(page, 4);
    await expect(note(page)).toHaveCount(0);
    await expect.poll(() => sessionLabelColor(page)).toBe(await tokenColor(page, "--text-3"));
  });
});

test.describe("장 마감 15:29:45", () => {
  test.use({ clockStart: "20261109152945", viewport: { width: 1440, height: 900 } });

  test("15:30:00 뒤 관심종목 상승·하락 수와 가장 많이 오른 종목을 토스트로 알린다", async ({ page, scenario }) => {
    watch(scenario, ["005930", "000660", "035420"], [quote("005930", 70_100, 1.59), quote("000660", 180_000, 2.01), quote("035420", 200_000, -0.58)]);
    scenario.reply("/api/symbols/000660", { body: { code: "000660", name: "SK하이닉스", kind: "common", market: "kospi", nxtEnabled: true } });
    scenario.reply("/api/symbols/035420", { body: { code: "035420", name: "NAVER", kind: "common", market: "kospi", nxtEnabled: true } });
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await pauseClock(page);
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("장후 동시호가");
    await advanceTo(page, "15:30:00");
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("NXT 애프터");
    await advanceBy(page, 4);
    await expect(page.getByRole("status").filter({ hasText: "장 마감 · 관심종목" })).toHaveText(/장 마감 · 관심종목 상승 2 · 하락 1 · 가장 많이 오른 SK하이닉스 \+2\.01%/);
  });
});

function closeToday(scenario: Scenario) {
  scenario.live.status({ realtime: "live", since: Math.floor(scenario.now / 1000), backfilling: false, marketClosedToday: true });
}

test.describe("휴장일 2026-12-25(금) 08:49:45", () => {
  test.use({ clockStart: "20261225084945", viewport: { width: 1440, height: 900 } });

  test("동시호가 진입 안내와 정규장 카운트다운, 장 시작 안내가 나오지 않는다", async ({ page, scenario }) => {
    closeToday(scenario);
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await pauseClock(page);
    await advanceTo(page, "08:50:00");
    await expect(chip(page)).toHaveAttribute("data-session", "closed");
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("휴장");
    await advanceBy(page, 1);
    await expect(note(page)).toHaveCount(0);
    await advanceTo(page, "08:59:50");
    await expect(note(page)).toHaveCount(0);
    await advanceTo(page, "09:00:01");
    await expect(chip(page)).toHaveAttribute("data-session", "closed");
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("휴장");
    await expect(note(page)).toHaveCount(0);
  });
});

test.describe("휴장일 2026-12-25(금) 15:29:45", () => {
  test.use({ clockStart: "20261225152945", viewport: { width: 1440, height: 900 } });

  test("15:30 뒤에도 마감 요약 토스트가 나오지 않는다", async ({ page, scenario }) => {
    closeToday(scenario);
    watch(scenario, ["005930"], [quote("005930", 70_100, 1.59)]);
    await page.clock.install({ time: scenario.now });
    await page.goto("/");
    await pauseClock(page);
    await advanceTo(page, "15:30:00");
    await expect(chip(page)).toHaveAttribute("data-session", "closed");
    await expect(chip(page).locator(".topbar-clock-session")).toHaveText("휴장");
    await advanceBy(page, 4);
    await expect(page.getByRole("status").filter({ hasText: "장 마감 · 관심종목" })).toHaveCount(0);
  });
});

const FLASH_BY_CLOCK = [
  { clockStart: "20261109100000", name: "정규장", flash: null },
  { clockStart: "20261109160000", name: "NXT 애프터", flash: "soft" },
  { clockStart: "20261109210000", name: "장 마감", flash: "off" },
] as const;

for (const { clockStart, name, flash } of FLASH_BY_CLOCK) {
  test.describe(`장 밖 깜빡임 ${name}`, () => {
    test.use({ clockStart, viewport: { width: 1440, height: 900 } });

    test(`${name}의 깜빡임 강도는 ${flash ?? "그대로"}다`, async ({ page, scenario }) => {
      await page.clock.install({ time: scenario.now });
      await page.goto("/");
      await expect(chip(page).locator(".topbar-clock-session")).toHaveText(name);
      if (flash === null) await expect(page.locator("html")).not.toHaveAttribute("data-flash", /.+/);
      else await expect(page.locator("html")).toHaveAttribute("data-flash", flash);
    });
  });
}
