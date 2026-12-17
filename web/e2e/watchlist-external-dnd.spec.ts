import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Ranking } from "../src/api/generated/Ranking";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { allResult } from "./fixtures/screener";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test } from "./screener-harness";
import { firstChart } from "./harness";
import { rowOf as screenerRowOf, rows as screenerRows, updateBand, waitForUpdateToFinish, rerun } from "./screener-page";

const TRADE_AMOUNT: Ranking = {
  kind: "tradeAmount",
  market: "all",
  venue: "combined",
  excludes: { etfEtn: true, preferred: false },
  excludeManaged: false,
};

const watchPanel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const watchGroup = (page: Page, groupId: string) => watchPanel(page).locator(`[data-watch-group="${groupId}"]`);
const watchMemoRow = (page: Page, name: string) => watchPanel(page).getByRole("button", { name: `메모 ${name}`, exact: true }).locator("xpath=..");
const watchFold = (page: Page, name: string) => watchPanel(page).getByRole("button", { name: new RegExp(`^메모 ${name} 아래 \\d+종목 (접기|펴기)$`) });
const LOWER_HALF = { targetPosition: { x: 40, y: 18 } };
const watchMembership = (page: Page, groupName: string, code: string) =>
  watchPanel(page).getByRole("list", { name: groupName, exact: true }).locator(`li[data-code="${code}"]`);
const rankingRow = (page: Page, code: string) => page.locator(`[data-testid=ranking-row][data-code="${code}"]`);
const toast = (page: Page) => page.locator(".ui-toast").last();
const savedList = (scenario: Scenario) => scenario.documents.watchlists().lists[0]!;
const savedGroups = (scenario: Scenario) => savedList(scenario).groups.map((g) => [g.name, g.symbols]);

function seedRankingWatchLayout(scenario: Scenario, symbols: string[], groups: WatchGroup[]) {
  serveRankings(scenario, { rows: () => rankingRows(5) });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "main", name: "기본", symbols, groups }] });
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(current);
  const windows: LayoutWindow[] = [
    { ...baseChart, id: "chart-1", link: "a", symbol: "005930" },
    { id: "ranking-1", link: "a", kind: "ranking", ranking: TRADE_AMOUNT },
    { id: "watchlist-1", link: "a", kind: "watchlist" },
  ];
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.34,
          first: { kind: "group", id: "g-ranking", tabs: ["ranking-1"], active: "ranking-1" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.5,
            first: { kind: "group", id: "g-watch", tabs: ["watchlist-1"], active: "watchlist-1" },
            second: { kind: "group", id: "g-chart", tabs: ["chart-1"], active: "chart-1" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
  });
}

function seedScreenerWatchLayout(scenario: Scenario, symbols: string[], groups: WatchGroup[]) {
  scenario.documents.saveScreens({ revision: 1, screens: [{ id: "all", name: "모든 종목", markets: [], exclude: [], conditions: [] }] });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "main", name: "기본", symbols, groups }] });
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(current);
  const windows: LayoutWindow[] = [
    { ...baseChart, id: "chart-1", link: "a", symbol: "005930" },
    { id: "screener-1", link: "a", kind: "screener" },
    { id: "watchlist-1", link: "a", kind: "watchlist" },
  ];
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows,
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.36,
          first: { kind: "group", id: "g-screener", tabs: ["screener-1"], active: "screener-1" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.5,
            first: { kind: "group", id: "g-watch", tabs: ["watchlist-1"], active: "watchlist-1" },
            second: { kind: "group", id: "g-chart", tabs: ["chart-1"], active: "chart-1" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
  });
}

async function hoverDrag(page: Page, source: Locator, target: Locator, atHeight = 0.5) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * atHeight, { steps: 10 });
  await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height * atHeight);
}

test("순위 창에서 접힌 메모와 종목 행에 드롭하면 강조 뒤 그 자리에 추가된다", async ({ scenario, page }) => {
  seedRankingWatchLayout(scenario, ["005930", "086520"], [
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rankingRow(page, "000660")).toBeVisible();

  await watchMemoRow(page, "2차전지").hover();
  await watchFold(page, "2차전지").click();
  await expect(watchFold(page, "2차전지")).toHaveAttribute("aria-expanded", "false");

  await hoverDrag(page, rankingRow(page, "000660"), watchMemoRow(page, "2차전지"), 0.75);
  await expect(page.locator("[data-symbol-drag-chip]")).toBeVisible();
  await expect(watchMemoRow(page, "2차전지")).toHaveAttribute("data-drop-state", "accept");
  await expect(watchMemoRow(page, "2차전지")).toContainText("추가");
  await expect(watchGroup(page, "g2")).toHaveAttribute("data-symbol-drop-target", "group");

  await page.mouse.up();
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["000660", "086520"]]]);
  expect(savedList(scenario).symbols).toEqual(["005930", "086520", "000660"]);
  await expect(watchMembership(page, "2차전지", "000660")).toBeVisible();
  await expect(toast(page)).toContainText("SK하이닉스 · 2차전지에 넣었습니다");
  await expect(watchGroup(page, "g2")).not.toHaveAttribute("data-symbol-drop-target");

  await rankingRow(page, "035420").dragTo(watchMembership(page, "반도체", "005930"));
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["035420", "005930"]], ["2차전지", ["000660", "086520"]]]);
  expect(savedList(scenario).symbols).toEqual(["005930", "086520", "000660", "035420"]);
});

test("순위 창에서 이미 있는 종목을 다른 메모 아래에 드롭하면 두 자리에 두고 같은 메모 아래에는 또 넣지 않는다", async ({ scenario, page }) => {
  seedRankingWatchLayout(scenario, ["005930", "086520"], [
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rankingRow(page, "005930")).toBeVisible();

  await rankingRow(page, "005930").dragTo(watchMemoRow(page, "2차전지"), LOWER_HALF);
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["005930", "086520"]]]);
  expect(savedList(scenario).symbols).toEqual(["005930", "086520"]);
  await expect(toast(page)).toContainText("삼성전자 · 2차전지에 넣었습니다");

  await rankingRow(page, "005930").dragTo(watchMemoRow(page, "반도체"), LOWER_HALF);
  await expect(toast(page)).toContainText("이미 반도체에 있습니다");
  expect(savedGroups(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["005930", "086520"]]]);
});

test("스크리너 결과 행의 종목명에서 관심종목 메모와 차트로 드래그 앤 드롭할 수 있다", async ({ scenario, screener, page }) => {
  const result = allResult();
  const [first, second, third] = result.rows;
  seedScreenerWatchLayout(scenario, [first!.symbol], [
    { id: "g1", name: "반도체", symbols: [first!.symbol] },
    { id: "g2", name: "관찰", symbols: [] },
  ]);
  screener.showResult(result);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await updateBand(page).getByRole("button", { name: "처음 받기", exact: true }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(screenerRows(page)).toHaveCount(result.rows.length);

  await screenerRowOf(page, second!.symbol).getByRole("button").dragTo(watchMemoRow(page, "관찰"), LOWER_HALF);
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", [first!.symbol]], ["관찰", [second!.symbol]]]);
  await expect(toast(page)).toContainText(`${second!.name} · 관찰에 넣었습니다`);

  await screenerRowOf(page, first!.symbol).getByRole("button").dragTo(watchMembership(page, "관찰", second!.symbol));
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", [first!.symbol]], ["관찰", [first!.symbol, second!.symbol]]]);
  expect(savedList(scenario).symbols).toEqual([first!.symbol, second!.symbol]);

  const chartPanel = page.locator('[data-canvas-window="chart-1"] .window-panel');
  await screenerRowOf(page, third!.symbol).getByRole("button").dragTo(chartPanel);
  await expect(page.locator('[data-canvas-window="chart-1"] section[aria-label^="칸 "]')).toHaveAttribute("aria-label", new RegExp(third!.name));
});

test("빈 관심종목과 목록 아래 빈 바닥에 순위 종목을 드롭할 수 있다", async ({ scenario, page }) => {
  seedRankingWatchLayout(scenario, [], []);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rankingRow(page, "000660")).toBeVisible();
  await expect(watchPanel(page).getByText("관심종목이 없습니다")).toBeVisible();

  const tail = watchPanel(page).locator("[data-watch-cell-tail]");
  await hoverDrag(page, rankingRow(page, "000660"), tail);
  await expect(tail).toHaveAttribute("data-symbol-drop-target", "cell-tail");
  await page.mouse.up();
  await pollSaved(() => savedList(scenario).symbols).toEqual(["000660"]);
  await expect(watchPanel(page).locator('li[data-code="000660"]')).toBeVisible();

  await rankingRow(page, "035420").dragTo(tail);
  await pollSaved(() => savedGroups(scenario)).toEqual([["", ["000660", "035420"]]]);
  expect(savedList(scenario).symbols).toEqual(["000660", "035420"]);
});
