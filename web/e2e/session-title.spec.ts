import type { Quote } from "../src/api/generated/Quote";
import { CONNECTED_KIWOOM, DEFAULT_SYSTEM_SETTINGS } from "./fixtures/scenario";
import { cell, chartOf, expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const quote = (price: number, change: number, changeRate: number): Quote => ({ symbol: "005930", price, change, changeRate, volume: 1_300_000, t: 1794186000, source: "realtime", venue: "combined" });

function watchSamsung(scenario: Scenario) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ lists: current.lists.map((list, i) => i === 0 ? { ...list, symbols: ["005930"] } : list), revision: current.revision + 1 });
  scenario.reply("/api/quotes", { body: [quote(70_100, 1_100, 1.59)] });
}

test("탭 제목에 활성 종목의 현재가와 등락이 들어가고 새 시세가 오면 1초 안에 따라간다", async ({ page, scenario }) => {
  watchSamsung(scenario);
  await page.clock.install({ time: scenario.now });
  await page.goto("/?symbol=005930");
  await expect.poll(() => page.title()).toBe("삼성전자 70,100 ▲1.59% · tikk");

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(69_000, -1_000, -0.58)] });
  await page.clock.fastForward(1000);
  await expect.poll(() => page.title()).toBe("삼성전자 69,000 ▼0.58% · tikk");
});

test("관심종목에서 뺀 활성 종목은 굳은 시세 대신 이름만 제목에 남는다", async ({ page, scenario }) => {
  watchSamsung(scenario);
  await page.clock.install({ time: scenario.now });
  await page.goto("/?symbol=005930");
  await expect.poll(() => page.title()).toBe("삼성전자 70,100 ▲1.59% · tikk");
  const panel = page.getByRole("complementary", { name: "관심종목" });
  await panel.locator('li[data-code="005930"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "관심종목에서 빼기" }).click();
  await expect(panel.locator('li[data-code="005930"]')).toHaveCount(0);
  await pollSaved(() => scenario.live.messages.filter((frame) => frame.type === "watch").at(-1)?.symbols).toEqual(["IDX:001", "IDX:101", "IDX:201"]);
  scenario.live.update("005930", { c: 69_000 });
  await expect(chartOf(cell(page))).toHaveAttribute("data-last-close", "69000");
  await page.clock.fastForward(5000);
  expect(await page.title()).toBe("삼성전자 · tikk");
});

test("모의 투자 환경이면 같은 제목 앞에 모의 접두가 붙는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, environment: "mock" };
  scenario.reply((url) => url.pathname === "/api/system/settings", { body: { ...DEFAULT_SYSTEM_SETTINGS, environment: "mock" } });
  watchSamsung(scenario);
  await page.clock.install({ time: scenario.now });
  await page.goto("/?symbol=005930");
  await expect.poll(() => page.title()).toBe("[모의] 삼성전자 70,100 ▲1.59% · tikk");
});

test("시세 구독이 없는 종목은 요청을 늘리지 않고 이름만 제목에 붙인다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/?symbol=005930");
  await expect.poll(() => page.title()).toBe("삼성전자 · tikk");
  expect(
    scenario.requests.filter((request) => {
      const url = new URL(request.url());
      return url.pathname === "/api/quotes" && (url.searchParams.get("symbols") ?? "").split(",").includes("005930");
    }),
  ).toHaveLength(0);
});

test("차트가 아닌 페이지의 제목에는 종목이 들어가지 않는다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/market");
  await expect(page.getByTestId("topbar-clock")).toBeVisible();
  await page.clock.fastForward(2000);
  expect(await page.title()).toBe("tikk");
});

test("인터넷이 끊기면 파비콘에 점이 생기고 돌아오면 사라진다", async ({ page, scenario, context }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  const dot = page.locator("link[data-tab-title-dot]");
  await expect(page.locator("footer.status-bar").getByRole("status").first()).toHaveText("실시간 연결됨");
  await expect(dot).toHaveCount(0);
  await context.setOffline(true);
  await expect(dot).toHaveAttribute("data-tab-title-dot", "danger");
  await expect(dot).toHaveAttribute("href", /^data:image\/svg\+xml,/);
  await context.setOffline(false);
  await expect(dot).toHaveCount(0);
});
