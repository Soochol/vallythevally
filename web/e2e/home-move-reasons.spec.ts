import type { MoveReasonDirection } from "../src/api/generated/MoveReasonDirection";
import type { MoveReasonList } from "../src/api/generated/MoveReasonList";
import type { MoveReasonListEntry } from "../src/api/generated/MoveReasonListEntry";
import { CommunityFixture } from "./fixtures/community";
import { homeSection, openHome, pageFitsWidth } from "./fixtures/home-page";
import { serveMarketRankings } from "./fixtures/market-data";
import { breadthPick, breadthStocks } from "./fixtures/market-page";
import type { Scenario } from "./fixtures/scenario";
import { expect, fixedWait, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SINCE = Date.parse("2026-11-09T09:41:00+09:00") / 1000;

const entry = (symbol: string, name: string, direction: MoveReasonDirection, reason: string): MoveReasonListEntry => ({
  symbol,
  name,
  direction,
  changePct: direction === "up" ? 8 : -6,
  changePctAt: SINCE,
  since: SINCE,
  tradedMillionWon: 2_500,
  primary: { kind: "news", reason, press: "이데일리", articleTime: "09:40:00" },
});

const HYNIX = entry("000660", "SK하이닉스", "up", "HBM 공급 계약 확대");
const LG = entry("051910", "LG화학", "down", "배터리 소재 판가 하락 부담");
const LONG = entry("000660", "SK하이닉스", "up", "글로벌 인공지능 데이터센터 증설 수요 폭증으로 차세대 고대역폭메모리 대규모 장기 공급 계약 체결 소식");

function serveReasons(scenario: Scenario, entries: readonly MoveReasonListEntry[]): void {
  scenario.on(
    (url) => url.pathname === "/api/move-reasons",
    (request) => {
      const direction = new URL(request.url()).searchParams.get("direction") === "down" ? "down" : "up";
      return { body: { direction, items: entries.filter((each) => each.direction === direction) } satisfies MoveReasonList };
    },
  );
}

const reasonRequests = (scenario: Scenario): number => scenario.requests.filter((request) => new URL(request.url()).pathname === "/api/move-reasons").length;

test("고른 종목의 하루 그래프 위에 움직인 이유를 적고, 구획이 보이기 전에는 이유를 받지 않는다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  serveReasons(scenario, [HYNIX, LG]);
  scenario.on((url) => url.pathname === "/api/watch/day", () => ({ body: { date: "2026-11-09", cellMinutes: 5, lines: [{ symbol: "000660", startMinute: 540, rates: [1, 4, 9, 6, 8.2] }] } }));
  const home = await openHome(page);
  await fixedWait(page, 400, "구획이 화면 밖일 때 등락 이유 요청이 나가지 않는지 확인");
  expect(reasonRequests(scenario)).toBe(0);

  await homeSection(home, "breadth").scrollIntoViewIfNeeded();
  await breadthPick(page, /^상승률/).click();
  const chosen = homeSection(home, "breadth").getByRole("region", { name: "고른 종목" });
  await breadthStocks(page).filter({ hasText: "SK하이닉스" }).hover();
  await expect(chosen.getByRole("heading", { name: "SK하이닉스" })).toBeVisible();
  await expect(chosen).toContainText("HBM 공급 계약 확대");
  await expect(chosen.getByTestId("breadth-stock-plot")).toContainText("09:10 +9.00%");

  await breadthPick(page, /^하락률/).click();
  await breadthStocks(page).filter({ hasText: "LG화학" }).hover();
  await expect(chosen).toContainText("배터리 소재 판가 하락 부담");
});

test("등락 이유를 받지 못해도 순위는 그대로 보인다", async ({ page, scenario }) => {
  serveMarketRankings(scenario);
  scenario.on(
    (url) => url.pathname === "/api/move-reasons",
    () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "받지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } }),
  );
  const home = await openHome(page);
  const breadth = homeSection(home, "breadth");
  await breadth.scrollIntoViewIfNeeded();
  await breadthPick(page, /^상승률/).click();
  await expect(breadthStocks(page).first()).toContainText("SK하이닉스");
  await expect(breadth.getByRole("alert")).toHaveCount(0);
});

test("로그아웃 홈도 고른 종목의 하루 그래프와 이유, 신고가 목록을 보이고, 종목을 누르면 로그인 창이 열린다", async ({ page, scenario }) => {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  serveMarketRankings(scenario);
  serveReasons(scenario, [HYNIX, LG]);
  scenario.on((url) => url.pathname === "/api/watch/day", () => ({ body: { date: "2026-11-09", cellMinutes: 5, lines: [{ symbol: "000660", startMinute: 540, rates: [1, 4, 9, 6, 8.2] }] } }));
  scenario.publicMode.enable(null);

  const home = await openHome(page);
  const breadth = homeSection(home, "breadth");
  await breadth.scrollIntoViewIfNeeded();
  await expect(breadthPick(page, /신고가/)).toBeVisible();
  await breadthPick(page, /^상승률/).click();
  const hynix = breadthStocks(page).filter({ hasText: "SK하이닉스" });
  await hynix.hover();
  const chosen = breadth.getByRole("region", { name: "고른 종목" });
  await expect(chosen).toContainText("HBM 공급 계약 확대");
  await expect(chosen.getByTestId("breadth-stock-plot")).toContainText("09:10 +9.00%");
  await hynix.click();
  await expect(page.getByRole("dialog", { name: "로그인", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

for (const width of [1280, 1440, 1920] as const) {
  test(`${width}px에서 긴 이유가 고른 종목 칸 밖으로 넘치지 않는다`, async ({ page, scenario }) => {
    serveMarketRankings(scenario);
    serveReasons(scenario, [LONG]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    const home = await openHome(page);
    await homeSection(home, "breadth").scrollIntoViewIfNeeded();
    await breadthPick(page, /^상승률/).click();
    await breadthStocks(page).first().hover();
    const chosen = homeSection(home, "breadth").getByRole("region", { name: "고른 종목" });
    await expect(chosen).toContainText("글로벌 인공지능");
    expect(await pageFitsWidth(page)).toBe(true);
    const outside = await chosen.evaluate((element) => {
      const right = element.getBoundingClientRect().right;
      return [...element.querySelectorAll("h3, p, b, small")].filter((node) => node.getBoundingClientRect().right > right + 1).map((node) => node.textContent);
    });
    expect(outside).toEqual([]);
  });
}
