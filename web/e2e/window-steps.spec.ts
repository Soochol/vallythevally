import type { Page, TestInfo } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Ranking } from "../src/api/generated/Ranking";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { rankingRows, serveRankings } from "./fixtures/ranking-data";

test.use({ viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TRADE_AMOUNT: Ranking = { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false };
const GAINERS: Ranking = { kind: "gainers", market: "all", venue: "combined", includeLimit: true, minTradeAmount: "any", excludes: { etfEtn: true, preferred: false }, excludeManaged: false };

function seedCanvas(scenario: Scenario, ranking: Ranking = TRADE_AMOUNT) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "ranking", link: null, kind: "ranking", ranking },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  const canvas = { rects: { "cell-0": { x: 0, y: 0, w: .3, h: .9 }, ranking: { x: .32, y: 0, w: .4, h: .9 }, watchlist: { x: .74, y: 0, w: .25, h: .9 } }, order: ["cell-0", "ranking", "watchlist"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

const frame = (page: Page, id: string) => page.locator(`section[data-canvas-window="${id}"]`);
const setFrameWidth = (page: Page, id: string, width: number) => frame(page, id).evaluate((el, w) => { (el as HTMLElement).style.width = `${w}px`; }, width);
const shot = async (page: Page, info: TestInfo, id: string, name: string) =>
  info.attach(name, { body: await frame(page, id).screenshot(), contentType: "image/png" });

test("모든 창 본문은 win 크기 컨테이너이고 size 격리 뒤에도 창 높이를 그대로 채운다", async ({ page }, info) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const hosts = await page.locator(".window-panel > .dock-window-host").evaluateAll((els) => els.map((el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const panel = el.parentElement!.getBoundingClientRect();
    return { name: style.containerName, type: style.containerType, height: Math.round(box.height), panel: Math.round(panel.height), width: Math.round(box.width), panelWidth: Math.round(panel.width) };
  }));
  expect(hosts.length).toBeGreaterThan(1);
  for (const host of hosts) {
    expect(host).toMatchObject({ name: "win", type: "size" });
    expect(host.height).toBeGreaterThan(0);
    expect(host.height).toBe(host.panel);
    expect(host.width).toBe(host.panelWidth);
  }
  await info.attach("dock", { body: await page.screenshot(), contentType: "image/png" });
});

test("순위 창이 좁아지면 등락 금액을 빼고 종목명 툴팁에 그 값을 보인다", async ({ page, scenario }, info) => {
  serveRankings(scenario, { rows: () => rankingRows(30).map((row) => ({ ...row, figures: { kind: "movers", priceChange: 12_300, volume: 3_210_000 } })) });
  seedCanvas(scenario, GAINERS);
  await page.goto("/");
  const ranking = frame(page, "ranking");
  const first = ranking.getByTestId("ranking-row").first();
  await expect(first).toBeVisible();
  expect(await first.locator(".symbol-mark").boundingBox()).toMatchObject({ width: 30, height: 30 });
  const change = first.locator('[data-col="priceChange"]');
  const name = first.locator("td.rk-name b");

  await setFrameWidth(page, "ranking", 560);
  await expect(change).toBeVisible();
  await expect(name).not.toHaveAttribute("title", /전일대비/);
  await shot(page, info, "ranking", "ranking-wide");

  await setFrameWidth(page, "ranking", 330);
  await expect(change).toHaveCount(0);
  await expect(name).toHaveAttribute("title", /\n전일대비 \+12,300/);
  await expect(first.locator('[data-col="price"]')).toBeVisible();
  await expect(first.locator('[data-col="changeRate"]')).toBeVisible();
  await shot(page, info, "ranking", "ranking-narrow");
});

test("관심종목은 W0 폭에서 낮은 순위 열을 숨기고 열 설정과 목록 메뉴에 창이 좁아 숨김을 같은 문구로 보인다", async ({ page, scenario }, info) => {
  serveRankings(scenario);
  seedCanvas(scenario);
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: ["005930", "000660"] }] });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, watchColumns: ["price", "changeRate", "program", "whale"], revision: ui.revision + 1 });
  await page.goto("/");
  const watch = frame(page, "watchlist");
  const template = () => watch.locator('[aria-hidden="true"][style*="grid-template-columns"]').first().evaluate((el) => (el as HTMLElement).style.gridTemplateColumns);

  await setFrameWidth(page, "watchlist", 420);
  await expect.poll(template).toBe("30px minmax(0px, 1fr) 69px 69px 82px");
  await shot(page, info, "watchlist", "watchlist-W2");

  await setFrameWidth(page, "watchlist", 350);
  await expect.poll(template).toBe("30px minmax(0px, 1fr) 69px 82px");

  await setFrameWidth(page, "watchlist", 260);
  await expect(watch.locator("[data-list-head]")).toHaveCount(0);
  await expect(watch.locator('[data-cell="price"]').first()).toBeVisible();
  await shot(page, info, "watchlist", "watchlist-W0");

  await watch.getByRole("button", { name: "관심종목 열 설정" }).click();
  const picker = page.getByRole("dialog", { name: "관심종목 열 설정" });
  await expect(picker.locator("li", { has: page.getByRole("switch", { name: "프로그램" }) })).toContainText("창이 좁아 숨김");
  await expect(picker.locator("li", { has: page.getByRole("switch", { name: "고래" }) })).toContainText("창이 좁아 숨김");
  await info.attach("watchlist-W0-picker", { body: await page.screenshot(), contentType: "image/png" });
});
