import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Ranking } from "../src/api/generated/Ranking";
import type { WatchGroup } from "../src/api/generated/WatchGroup";
import { allResult } from "./fixtures/screener";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";
import { DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test } from "./screener-harness";
import { firstChart } from "./harness";
import { rowOf as screenerRowOf, rows as screenerRows, runButton, updateBand, waitForUpdateToFinish } from "./screener-page";

const TRADE_AMOUNT: Ranking = {
  kind: "tradeAmount",
  market: "all",
  venue: "combined",
  excludes: { etfEtn: true, preferred: false },
  excludeManaged: false,
};

const watchPanel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const watchGroup = (page: Page, groupId: string) => watchPanel(page).locator(`[data-watch-group="${groupId}"]`);
const watchGroupHeadButton = (page: Page, name: string) => watchPanel(page).getByRole("button", { name: new RegExp(`^${name} \\d+종목$`) });
const watchGroupHead = (page: Page, name: string) => watchGroupHeadButton(page, name).locator("xpath=..");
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

async function hoverDrag(page: Page, source: Locator, target: Locator) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height / 2);
}

test("순위 창에서 접힌 그룹 헤더와 그룹 행에 드롭하면 강조 뒤 그 그룹에 추가된다", async ({ scenario, page }) => {
  seedRankingWatchLayout(scenario, ["005930"], [
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: [] },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rankingRow(page, "000660")).toBeVisible();

  await watchGroupHeadButton(page, "2차전지").click();
  await expect(watchGroupHeadButton(page, "2차전지")).toHaveAttribute("aria-expanded", "false");

  await hoverDrag(page, rankingRow(page, "000660"), watchGroupHead(page, "2차전지"));
  await expect(page.locator("[data-symbol-drag-chip]")).toBeVisible();
  await expect(watchGroupHead(page, "2차전지")).toHaveAttribute("data-drop-state", "accept");
  await expect(watchGroupHead(page, "2차전지")).toContainText("추가");
  await expect(watchGroup(page, "g2")).toHaveAttribute("data-symbol-drop-target", "group");

  await page.mouse.up();
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["000660"]]]);
  expect(savedList(scenario).symbols).toEqual(["005930", "000660"]);
  await expect(watchGroupHeadButton(page, "2차전지")).toHaveAttribute("aria-expanded", "true");
  await expect(watchMembership(page, "2차전지", "000660")).toBeVisible();
  await expect(toast(page)).toContainText("SK하이닉스 · 2차전지에 넣었습니다");
  await expect(watchGroup(page, "g2")).not.toHaveAttribute("data-symbol-drop-target");

  await rankingRow(page, "035420").dragTo(watchMembership(page, "반도체", "005930"));
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["035420", "005930"]], ["2차전지", ["000660"]]]);
  expect(savedList(scenario).symbols).toEqual(["005930", "000660", "035420"]);
});

test("순위 창에서 이미 다른 그룹에 있는 종목을 다른 그룹에 드롭하면 중복 소속으로 넣고 같은 그룹은 중복 삽입하지 않는다", async ({ scenario, page }) => {
  seedRankingWatchLayout(scenario, ["005930", "086520"], [
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rankingRow(page, "005930")).toBeVisible();

  await rankingRow(page, "005930").dragTo(watchGroupHead(page, "2차전지"));
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520", "005930"]]]);
  expect(savedList(scenario).symbols).toEqual(["005930", "086520"]);
  await expect(toast(page)).toContainText("삼성전자 · 2차전지에 넣었습니다");

  await rankingRow(page, "005930").dragTo(watchGroupHead(page, "반도체"));
  await expect(toast(page)).toContainText("이미 반도체에 있습니다");
  expect(savedGroups(scenario)).toEqual([["반도체", ["005930"]], ["2차전지", ["086520", "005930"]]]);
});

test("스크리너 결과 행의 종목명에서 관심종목 그룹과 차트로 드래그 앤 드롭할 수 있다", async ({ scenario, screener, page }) => {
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
  await runButton(page).click();
  await expect(screenerRows(page)).toHaveCount(result.rows.length);

  await screenerRowOf(page, second!.symbol).getByRole("button").dragTo(watchGroupHead(page, "관찰"));
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", [first!.symbol]], ["관찰", [second!.symbol]]]);
  await expect(toast(page)).toContainText(`${second!.name} · 관찰에 넣었습니다`);

  await screenerRowOf(page, first!.symbol).getByRole("button").dragTo(watchMembership(page, "관찰", second!.symbol));
  await pollSaved(() => savedGroups(scenario)).toEqual([["반도체", [first!.symbol]], ["관찰", [first!.symbol, second!.symbol]]]);
  expect(savedList(scenario).symbols).toEqual([first!.symbol, second!.symbol]);

  const chartPanel = page.locator('[data-canvas-window="chart-1"] .window-panel');
  await screenerRowOf(page, third!.symbol).getByRole("button").dragTo(chartPanel);
  await expect(page.locator('[data-canvas-window="chart-1"] section[aria-label^="칸 "]')).toHaveAttribute("aria-label", new RegExp(third!.name));
});

test("빈 관심종목 목록 영역과 새 그룹 칸에 순위 종목을 드롭할 수 있다", async ({ scenario, page }) => {
  seedRankingWatchLayout(scenario, [], []);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(rankingRow(page, "000660")).toBeVisible();
  await expect(watchPanel(page).getByText("기본에 종목이 없습니다")).toBeVisible();

  const dropArea = watchPanel(page).locator("[data-watch-drop-area]");
  await hoverDrag(page, rankingRow(page, "000660"), dropArea);
  await expect(dropArea).toHaveAttribute("data-symbol-drop-target", "list");
  await page.mouse.up();
  await pollSaved(() => savedList(scenario).symbols).toEqual(["000660"]);
  await expect(watchPanel(page).locator('li[data-code="000660"]')).toBeVisible();

  const newGroupButton = watchPanel(page).getByRole("button", { name: "새 그룹", exact: true });
  await rankingRow(page, "035420").dragTo(newGroupButton);
  await pollSaved(() => savedGroups(scenario)).toEqual([["기본", ["000660"]], ["그룹 1", ["035420"]]]);
  expect(savedList(scenario).symbols).toEqual(["000660", "035420"]);
  await expect(watchPanel(page).getByRole("textbox", { name: "그룹 이름" })).toBeVisible();
});
