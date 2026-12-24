import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Ranking } from "../src/api/generated/Ranking";
import { seedHeatmapThemes, HEATMAP_TABLE } from "./fixtures/heatmap-data";
import { serveRankings } from "./fixtures/ranking-data";
import { type Scenario, DEFAULT_LAYOUT_ID, expect, test } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TRADE_AMOUNT: Ranking = { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false };

function rankingLayout(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS };
  const windows: LayoutWindow[] = [chart, { id: "ranking", link: "a", kind: "ranking", ranking: TRADE_AMOUNT }, ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "ranking")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

test("순위가 비어 있으면 바닥에 범위와 끝 문구 없이 받은 순위가 없다는 말만 남긴다", async ({ page, scenario }) => {
  serveRankings(scenario, { rows: () => [] });
  rankingLayout(scenario);
  await page.goto("/chart");
  const window = page.getByTestId("ranking-window");
  await expect(window.getByText("순위가 비어 있습니다")).toBeVisible();
  const foot = window.getByTestId("ranking-foot");
  await expect(foot).not.toContainText("위까지");
  await expect(foot).toContainText("받은 순위가 없습니다");
  await expect(foot.locator(".rk-source")).toHaveAttribute("title", "통합");
  await expect(window.getByTestId("ranking-end")).toHaveCount(0);
});

test("히트맵에 테마가 없으면 머리의 시세 상태를 숨긴다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [] });
  await page.goto("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).getByText("테마가 없습니다")).toBeVisible();
  await expect(page.getByText("시세를 기다리는 중")).toHaveCount(0);
  await expect(page.getByRole("status", { name: "자료 신선도" })).toHaveCount(0);
});
