import type { Page } from "@playwright/test";
import type { WatchDayPage } from "../src/api/generated/WatchDayPage";
import { DEFAULT_LAYOUT_ID, expect, firstChart, windowHeaderById, type Scenario, test } from "./harness";

const NAMES: Record<string, [string, number, number]> = {
  "005930": ["삼성전자", 71200, 2.31], "000660": ["SK하이닉스", 248500, 4.85], "042700": ["한미반도체", 98700, -3.12], "086520": ["에코프로", 62300, 1.05],
  "035420": ["NAVER", 214000, -0.93], "035720": ["카카오", 41250, 0.24], "012450": ["한화에어로스페이스", 912000, 7.42], "329180": ["HD현대중공업", 388500, -1.77],
};
const CODES = Object.keys(NAMES);
const CELLS = 79;
const rates = (seed: number, end: number) => Array.from({ length: CELLS }, (_, i) => {
  const t = i / (CELLS - 1);
  return Math.round((end * t + Math.sin(i / 6 + seed) * 1.1 * Math.sin(Math.PI * t) + Math.sin(i / 2.1 + seed * 3) * 0.25) * 100) / 100;
});

function seed(scenario: Scenario, w: number, h = 0.92) {
  scenario.reply("/api/quotes", { body: CODES.map((symbol, i) => ({ symbol, price: NAMES[symbol]![1], change: Math.round(NAMES[symbol]![1] * NAMES[symbol]![2] / 100), changeRate: NAMES[symbol]![2], volume: 1_000_000, tradedMillionWon: (9 - i) * 83_000, t: 1793952000, source: "polled" })) });
  for (const code of CODES) scenario.reply(`/api/symbols/${code}`, { body: { code, name: NAMES[code]![0], kind: "common", market: "kospi", nxtEnabled: true } });
  const body: WatchDayPage = { date: "2026-12-30", cellMinutes: 5, lines: CODES.map((symbol, i) => ({ symbol, startMinute: 540, rates: rates(i, NAMES[symbol]![2]) })) };
  scenario.on((url) => url.pathname === "/api/watch/day", () => ({ body }));
  scenario.documents.saveWatchlists({ revision: 100, version: 3, lists: [
    { id: "L", name: "기본", symbols: CODES, groups: [
      { id: "a", name: "반도체", icon: "cpu", color: "#6D4EBF", effect: "quiet", symbols: ["005930", "000660", "042700"] },
      { id: "b", name: "실적 발표 앞둔 종목은 비중을 줄여서 본다", symbols: ["086520", "035420", "035720"] },
      { id: "c", name: "방산·조선", color: "#007061", effect: "fade", symbols: ["012450", "329180"] } ] },
    { id: "M", name: "내일 볼 것", symbols: ["005930"], groups: [{ id: "m", name: "", symbols: ["005930"] }] } ] });
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...current, revision: current.revision + 1,
    windows: [{ ...firstChart(current), id: "chart-1", link: null, symbol: "005930" }, { id: "watchlist", link: null, kind: "watchlist" }],
    placement: { v: 1, dock: null, canvas: { rects: { "chart-1": { x: 0.7, y: 0.02, w: 0.28, h: 0.5 }, watchlist: { x: 0.01, y: 0.02, w: w / 1380, h } }, order: ["chart-1", "watchlist"] } } });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const head = (page: Page) => windowHeaderById(page, "watchlist");
const overlay = (page: Page) => page.getByTestId("watch-overlay");
const lines = (page: Page) => panel(page).locator("li[data-code] [data-day-line]");

async function open(page: Page, scenario: Scenario, width: number) {
  await page.setViewportSize({ width: 1440, height: 800 });
  seed(scenario, width);
  await page.goto("/chart");
  await expect(panel(page).locator('li[data-code="329180"]')).toContainText("HD현대중공업");
}

async function showOverlay(page: Page, control: "radio" | "button") {
  await head(page).hover();
  await head(page).getByRole(control, { name: "겹쳐 보기" }).click();
  await expect(overlay(page)).toBeVisible();
}

test("창이 좁으면 선이 빠지고 줄 배경에도 그리지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 250);
  await expect(lines(page)).toHaveCount(0);
  await expect(panel(page).locator("li[data-code] svg path[d][fill^=url]")).toHaveCount(0);
});

test("창이 넓으면 선이 제 칸을 갖는다", async ({ page, scenario }) => {
  await open(page, scenario, 480);
  await expect(lines(page)).toHaveCount(CODES.length);
});

test("선은 270px 창에도 종목명, 가격과 겹치지 않고 들어간다", async ({ page, scenario }, info) => {
  await open(page, scenario, 280);
  expect((await panel(page).boundingBox())!.width).toBeLessThanOrEqual(270);
  await expect(lines(page)).toHaveCount(CODES.length);
  const row = panel(page).locator('li[data-code="329180"]');
  const line = (await row.locator("[data-day-line]").boundingBox())!;
  expect(line.width).toBeGreaterThanOrEqual(44);
  expect((await row.locator('[data-cell="price"]').boundingBox())!.x).toBeGreaterThanOrEqual(line.x + line.width);
  await info.attach("narrow", { body: await page.screenshot(), contentType: "image/png" });
});

test("선은 창이 넓어도 64×24로 남는다", async ({ page, scenario }, info) => {
  await open(page, scenario, 640);
  await expect.poll(() => lines(page).first().boundingBox()).toMatchObject({ width: 64, height: 24 });
  await expect.poll(() => panel(page).locator('[data-watch-group="c"] .watch-memo-lane [data-day-line]').boundingBox()).toMatchObject({ width: 64, height: 24 });
  await info.attach("wide", { body: await page.screenshot(), contentType: "image/png" });
});

test("긴 메모 글자는 평균 선을 가리고 평균 등락률은 남긴다", async ({ page, scenario }) => {
  await open(page, scenario, 330);
  const lane = (id: string) => panel(page).locator(`[data-watch-group="${id}"] .watch-memo-lane`);
  await expect(lane("b")).toHaveAttribute("data-crowded", "");
  await expect(lane("b").locator("[data-day-line]")).toBeHidden();
  await expect(lane("b")).toContainText("+0.12%");
  await expect(lane("c")).not.toHaveAttribute("data-crowded");
});

test("겹쳐 보기는 오른쪽 이름표로 이어지고 가리킨 종목과 시각을 보이며 묶음으로 추린다", async ({ page, scenario }) => {
  await open(page, scenario, 640);
  await showOverlay(page, "radio");
  await expect(overlay(page).locator("[data-strand]")).toHaveCount(CODES.length);
  await overlay(page).locator('[data-strand="042700"]').hover();
  await expect(overlay(page).locator('[data-strand="042700"]')).toHaveAttribute("data-pointed", "");
  await overlay(page).locator("canvas").hover({ position: { x: 200, y: 200 } });
  await expect(overlay(page).locator(".watch-overlay-readout")).toHaveText(/^1\d:\d\d [+−]\d+\.\d\d%$/);
  await overlay(page).getByRole("button", { name: "방산·조선", exact: true }).click();
  await expect(overlay(page).locator("[data-strand]")).toHaveCount(2);
  await head(page).hover();
  await head(page).getByRole("radio", { name: "목록" }).click();
  await expect(lines(page)).toHaveCount(CODES.length);
});

test("좁은 창에서는 단추 하나로 겹쳐 보기를 켜고, 메모 메뉴는 그 묶음만 겹쳐 연다", async ({ page, scenario }) => {
  await open(page, scenario, 330);
  await showOverlay(page, "button");
  await head(page).getByRole("button", { name: "겹쳐 보기" }).click();
  await expect(overlay(page)).toHaveCount(0);
  await panel(page).getByRole("button", { name: /^메모 반도체/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 묶음만 겹쳐 보기" }).click();
  await expect(overlay(page).getByRole("button", { name: "반도체", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(overlay(page).locator("[data-strand]")).toHaveCount(3);
});
