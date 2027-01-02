import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import type { LeadingSectors } from "../src/api/generated/LeadingSectors";
import type { MoveReasonDirection } from "../src/api/generated/MoveReasonDirection";
import type { MoveReasonList } from "../src/api/generated/MoveReasonList";
import type { MoveReasonListEntry } from "../src/api/generated/MoveReasonListEntry";
import type { WatchDayPage } from "../src/api/generated/WatchDayPage";
import { CommunityFixture } from "./fixtures/community";
import { type HeatmapTable, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { homeSection, openHome, pageFitsWidth } from "./fixtures/home-page";
import { serveMarketRankings } from "./fixtures/market-data";
import type { Scenario } from "./fixtures/scenario";
import { expect, test } from "./harness";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const TODAY = "2026-11-09";
const AT_09_41 = Date.parse("2026-11-09T09:41:00+09:00") / 1000;

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const TABLE: HeatmapTable = {
  "005930": { rate: 12, traded: 900_000 },
  "000660": { rate: 24, traded: 300_000 },
  "028260": { rate: -9, traded: 200_000 },
  "086520": { rate: -4, traded: 10_000 },
};

const THEMES: HeatmapThemes = {
  revision: 1,
  themes: [
    { id: "holding", name: "지주", symbols: ["028260", "086520"] },
    { id: "chips", name: "반도체", symbols: ["005930", "000660"] },
  ],
};

const news = (symbol: string, name: string, changePct: number, tradedMillionWon: number, reason: string, articleTitle?: string): MoveReasonListEntry => ({
  symbol,
  name,
  direction: changePct > 0 ? "up" : "down",
  changePct,
  changePctAt: AT_09_41,
  since: AT_09_41,
  tradedMillionWon,
  primary: { kind: "news", reason, press: "이데일리", articleTime: "09:20:00", ...(articleTitle !== undefined && { articleTitle }) },
});

const HBM = "[특징주] HBM 공급 계약 확대에 반도체주 강세";
const ENTRIES: Readonly<Record<MoveReasonDirection, readonly MoveReasonListEntry[]>> = {
  up: [news("005930", "삼성전자", 12, 900_000, "HBM 공급 계약 확대", HBM), news("000660", "SK하이닉스", 24, 300_000, "HBM 공급 계약 확대", HBM), news("009540", "HD한국조선해양", 8, 90_000, "LNG선 수주")],
  down: [news("028260", "삼성물산", -9, 200_000, "건설 부문 원가 상승")],
};

const LINES: WatchDayPage = {
  date: TODAY,
  cellMinutes: 5,
  lines: [
    { symbol: "005930", startMinute: 540, rates: [1, 2, 3, 4, 4, 8, 9, 10, 11, 12, 12, 12] },
    { symbol: "000660", startMinute: 540, rates: [2, 3, 4, 8, 8, 14, 18, 20, 22, 23, 24, 24] },
  ],
};

const ALL_STARS = Object.fromEntries(["recent", "settled", "direct", "money", "newMarket"].map((key) => [key, { met: true, reason: "이유" }])) as never;

const SECTORS: LeadingSectors = {
  today: TODAY,
  isToday: true,
  isShownDay: true,
  intraday: null,
  latest: {
    date: TODAY,
    asOf: AT_09_41,
    sectors: [
      {
        name: "반도체",
        summary: "새 공장을 짓기로 해, 장비 주문이 늘 수 있습니다",
        article: { press: "가나일보", url: "https://news.example/1", date: TODAY },
        stars: ALL_STARS,
        members: [
          { symbol: "005930", name: "삼성전자", price: 70_000, changeRate: 12, highRate: 13, tradedMillionWon: 900_000 },
          { symbol: "000660", name: "SK하이닉스", price: 200_000, changeRate: 24, highRate: 25, tradedMillionWon: 300_000 },
        ],
      },
      {
        name: "조선",
        summary: "LNG선을 새로 수주했습니다",
        article: { press: "가나일보", url: "https://news.example/2", date: TODAY },
        stars: ALL_STARS,
        members: [{ symbol: "009540", name: "HD한국조선해양", price: 180_000, changeRate: 8, highRate: 9, tradedMillionWon: 90_000 }],
      },
    ],
  },
};

function seed(scenario: Scenario): void {
  serveMarketRankings(scenario);
  seedHeatmapThemes(scenario, TABLE, THEMES);
  scenario.on(
    (url) => url.pathname === "/api/move-reasons",
    (request) => {
      const direction = new URL(request.url()).searchParams.get("direction") === "down" ? "down" : "up";
      return { body: { direction, items: [...ENTRIES[direction]] } satisfies MoveReasonList };
    },
  );
  scenario.on((url) => url.pathname === "/api/watch/day", () => ({ body: LINES }));
}

test("장중에는 함께 움직인 이유가 제목이고, 목차에서 고르거나 방향키로 옮기며, 종목을 가리키면 그 종목의 선이 된다", async ({ page, scenario }) => {
  seed(scenario);
  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();
  const title = themes.getByRole("heading", { level: 3 });
  const rate = themes.locator(".home-story-rate");

  await expect(title).toHaveText("HBM 공급 계약 확대");
  await expect(themes.getByRole("region", { name: "함께 움직인 이유" }).getByRole("button")).toHaveText([/삼성전자 외 1.*\+15\.00%/]);
  await expect(themes.getByRole("region", { name: "한 종목의 이유" }).getByRole("button")).toHaveText([/LNG선 수주.*HD한국조선해양/]);
  await expect(themes.getByRole("region", { name: "내린 테마" }).getByRole("button")).toHaveText([/지주.*건설 부문 원가 상승/]);
  await expect(rate).toContainText("09:20");
  await expect(rate).toContainText("+5.00%");
  await expect(rate).toContainText("+15.00%");
  await expect(themes.getByTestId("home-story-chart").locator(".home-story-thin")).toHaveCount(2);
  expect(await pageFitsWidth(page)).toBe(true);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-theme-reasons.png") });

  await themes.locator("[data-home-symbol='000660']").hover();
  await expect(rate).toContainText("+8.00%");
  await expect(rate).toContainText("SK하이닉스");

  await themes.getByRole("region", { name: "함께 움직인 이유" }).getByRole("button").press("ArrowUp");
  await expect(title).toHaveText("건설 부문 원가 상승");
  await expect(themes.locator("[data-story-pick='theme:holding']")).toBeFocused();
  await expect(themes.getByTestId("home-story-chart")).toHaveCount(0);
});

test("그날의 주도섹터가 올라오면 그 문장이 제목이 되고 히트맵의 그 섹터로 이어진다", async ({ page, scenario }) => {
  seed(scenario);
  scenario.on("/api/heatmap/leading-sectors", () => ({ body: SECTORS }));
  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();
  await expect(themes.getByRole("heading", { level: 3 })).toHaveText("새 공장을 짓기로 해, 장비 주문이 늘 수 있습니다");
  const sectors = themes.getByRole("region", { name: "주도섹터" }).getByRole("button");
  await expect(sectors).toHaveCount(2);
  await expect(themes.getByRole("region", { name: "함께 움직인 이유" })).toHaveCount(0);
  await expect(themes.getByRole("region", { name: "내린 테마" }).getByRole("button")).toHaveCount(1);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "home-theme-sectors.png") });
  await sectors.filter({ hasText: "LNG선을 새로 수주했습니다" }).click();
  await themes.getByRole("button", { name: "히트맵에서 보기" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/heatmap" && url.searchParams.get("view") === "leading" && url.searchParams.get("sector") === "조선");
  await expect(page.getByRole("region", { name: "조선 목록" })).toBeVisible();
});

test("로그아웃 홈도 추천 테마를 이유와 하루 선까지 보이고, 히트맵과 종목은 로그인 창을 연다", async ({ page, scenario }) => {
  void new CommunityFixture(scenario, { session: null, posts: [] });
  seed(scenario);
  scenario.recommendedThemes = THEMES;
  scenario.on("/api/heatmap/leading-sectors", () => ({ body: SECTORS }));
  scenario.publicMode.enable(null);
  const home = await openHome(page);
  const themes = homeSection(home, "themes");
  await themes.scrollIntoViewIfNeeded();
  await expect(themes.getByRole("heading", { level: 3 })).toHaveText("새 공장을 짓기로 해, 장비 주문이 늘 수 있습니다");
  await expect(themes.getByTestId("home-story-chart").locator(".home-story-thin")).toHaveCount(2);
  await expect(themes.getByRole("region", { name: "내린 테마" }).getByRole("button")).toHaveText([/지주.*건설 부문 원가 상승/]);

  const login = page.getByRole("dialog", { name: "로그인", exact: true });
  for (const locked of [themes.getByRole("button", { name: "히트맵에서 보기" }), themes.locator("[data-home-symbol='000660']")]) {
    await locked.click();
    await expect(login).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(login).toHaveCount(0);
  }
  await expect(page).toHaveURL(/\/$/);
});
