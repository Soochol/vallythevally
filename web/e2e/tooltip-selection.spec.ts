import type { Locator, Page } from "@playwright/test";
import type { ApiError } from "../src/api/generated/ApiError";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, chartPeriods, DEFAULT_LAYOUT_ID, expect, openChart, pauseClock, test, openShellAlert } from "./harness";
import { serveBacktest } from "./fixtures/backtest-data";
import { serveRankings } from "./fixtures/ranking-data";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const LONG_NAME = "KODEX 미국배당다우존스타겟커버드콜액티브";
const tip = (page: Page) => page.getByRole("tooltip");
const symbolCard = (page: Page) => page.locator("[data-card]");
const textTip = (page: Page) => tip(page).filter({ hasNot: symbolCard(page) });
const watchlist = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const watchName = (page: Page, code: string) => watchlist(page).locator(`li[data-code="${code}"] b`);
const rankRow = (page: Page) => page.getByTestId("ranking-row").first();

function seedWatchlist(scenario: Scenario) {
  scenario.reply("/api/symbols/0000D0", { body: { code: "0000D0", name: LONG_NAME, kind: "etf", market: "kospi", nxtEnabled: false } });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "source", name: "기본", symbols: ["005930", "0000D0"] }] });
}

function seedRanking(scenario: Scenario) {
  serveRankings(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS };
  const ranking: LayoutWindow = { id: "ranking", link: "a", kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } };
  scenario.documents.saveLayout({ ...layout, windows: [chart, ranking, ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "ranking")], placement: {}, revision: layout.revision + 1 });
}

async function open(page: Page) {
  await page.clock.install();
  await openChart(page, "/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function hoverPastDelay(page: Page, target: Locator) {
  await target.hover();
  await page.clock.runFor(1000);
}

async function dragAcross(page: Page, target: Locator, line: "middle" | "first" = "middle"): Promise<string> {
  const box = (await target.boundingBox())!;
  const y = box.y + (line === "middle" ? box.height / 2 : 10);
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, y, { steps: 6 });
  await page.mouse.up();
  return page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return active.value.slice(active.selectionStart ?? 0, active.selectionEnd ?? 0);
    return String(getSelection());
  });
}

test("보이는 글자와 같은 안내는 호버에서 뜨지 않고 초점에서도 잘렸을 때만 뜬다", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    for (const [i, width] of [300, 60].entries()) {
      const probe = document.createElement("div");
      probe.dataset.testid = width === 300 ? "whole" : "cut";
      probe.tabIndex = 0;
      probe.title = "보이는 글자와 같은 안내";
      probe.textContent = probe.title;
      probe.style.cssText = `position:fixed;left:40px;top:${40 + i * 60}px;width:${width}px;height:30px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;z-index:2147483647`;
      document.body.append(probe);
    }
  });
  await pauseClock(page);
  const whole = page.getByTestId("whole");
  const cut = page.getByTestId("cut");
  await hoverPastDelay(page, whole);
  await expect(whole).not.toHaveAttribute("title");
  await expect(tip(page)).toHaveCount(0);
  await hoverPastDelay(page, cut);
  await expect(cut).not.toHaveAttribute("title");
  await expect(tip(page)).toHaveCount(0);

  await page.mouse.move(700, 450);
  await expect(whole).toHaveAttribute("title", "보이는 글자와 같은 안내");
  await expect(cut).toHaveAttribute("title", "보이는 글자와 같은 안내");

  await whole.focus();
  await page.clock.runFor(1000);
  await expect(tip(page)).toHaveCount(0);
  await cut.focus();
  await page.clock.runFor(1000);
  await expect(tip(page)).toHaveText("보이는 글자와 같은 안내");
});

test("잘린 관심종목 이름에 마우스를 올리면 종목 카드만 뜨고 이름을 되풀이하는 툴팁은 없으며 떠나면 title이 복원된다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await open(page);
  await expect(watchName(page, "0000D0")).toHaveText(LONG_NAME);
  expect(await watchName(page, "0000D0").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await pauseClock(page);
  await hoverPastDelay(page, watchName(page, "005930"));
  await expect(symbolCard(page)).toBeVisible();
  await expect(textTip(page)).toHaveCount(0);
  await hoverPastDelay(page, watchName(page, "0000D0"));
  await expect(symbolCard(page)).toContainText(LONG_NAME);
  await expect(textTip(page)).toHaveCount(0);
  await expect(watchName(page, "0000D0")).not.toHaveAttribute("title");
  await page.mouse.move(700, 450);
  await expect(tip(page)).toHaveCount(0);
  await expect(watchName(page, "0000D0")).toHaveAttribute("title", LONG_NAME);
});

test("마우스 호버에서는 창 머리와 그리기 도구의 아이콘 단추에만 이름이나 닫을 수 없는 이유가 뜨고 보이는 글자와 이름이 같은 단추에는 뜨지 않는다", async ({ page, scenario }) => {
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, watchColumns: ["price", "changeRate", "program"], revision: ui.revision + 1 });
  await open(page);
  await pauseClock(page);
  await hoverPastDelay(page, watchlist(page).locator("[data-list-head]"));
  await expect(tip(page)).toHaveCount(0);
  await hoverPastDelay(page, page.getByRole("button", { name: "관심종목 닫기", exact: true }));
  await expect(tip(page)).toHaveText("닫기");

  const day = chartPeriods(page).getByRole("button", { name: "일", exact: true });
  const trendline = page.getByRole("button", { name: "추세선 고정 도구", exact: true });
  const closeChart = page.getByRole("button", { name: "차트 닫기", exact: true });

  await hoverPastDelay(page, day);
  await expect(tip(page)).toHaveCount(0);
  await hoverPastDelay(page, trendline);
  await expect(tip(page)).toContainText("추세선");
  const tool = (await trendline.boundingBox())!;
  const name = (await tip(page).boundingBox())!;
  expect(Math.round(name.x - tool.x - tool.width)).toBe(8);
  expect(Math.abs(name.y + name.height / 2 - tool.y - tool.height / 2)).toBeLessThan(1);
  await closeChart.hover({ force: true });
  await page.clock.runFor(1000);
  await expect(tip(page)).toHaveText("차트 창은 하나 이상 있어야 합니다");

  await page.mouse.move(700, 450);
  await expect(tip(page)).toHaveCount(0);
  await expect(closeChart).toHaveAttribute("title", "차트 창은 하나 이상 있어야 합니다");

  await day.focus();
  await page.clock.runFor(1000);
  await expect(tip(page)).toHaveCount(0);
  await trendline.focus();
  await page.clock.runFor(1000);
  await expect(tip(page)).toContainText("추세선");
});

test("관심종목과 순위 숫자, 설정 글은 끌어도 선택되지 않는다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  seedRanking(scenario);
  await page.goto("/chart");
  await expect(rankRow(page)).toBeVisible();
  await expect(watchName(page, "005930")).toBeVisible();
  expect(await dragAcross(page, rankRow(page).locator("[data-col]").first())).toBe("");
  expect(await dragAcross(page, watchlist(page).locator('li[data-code="005930"]'))).toBe("");
  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const text = settings.locator("p:visible, h3:visible, h2:visible").first();
  await expect(text).toHaveText(/\S/);
  expect(await dragAcross(page, text)).toBe("");
});

test("검색 입력칸, 여러 줄 입력과 오류 자세히 글은 끌어서 선택된다", async ({ page, scenario }) => {
  const stopped: ApiError = { error: { code: "kiwoom_auth_failed", message: "인증에 실패했습니다", reason: "auth_blocked", retryAt: null, manualActionRequired: true } };
  scenario.reply("/api/bars", { status: 503, body: stopped });
  await page.goto("/chart");
  const detail = (await openShellAlert(page)).locator("p");
  const selected = await dragAcross(page, detail);
  expect(selected.length).toBeGreaterThan(5);
  expect(await detail.textContent()).toContain(selected.trim());
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    for (const [i, tag] of ["input", "textarea", "pre"].entries()) {
      const probe = document.createElement(tag);
      probe.dataset.testid = `probe-${tag}`;
      if (probe instanceof HTMLInputElement || probe instanceof HTMLTextAreaElement) probe.value = "선택할 글자"; else probe.textContent = "선택할 글자";
      probe.style.cssText = `position:fixed;left:40px;top:${40 + i * 60}px;width:300px;height:40px;z-index:2147483647`;
      document.body.append(probe);
    }
  });
  for (const tag of ["input", "textarea", "pre"]) expect(await dragAcross(page, page.getByTestId(`probe-${tag}`), tag === "input" ? "middle" : "first"), tag).toBe("선택할 글자");
});

test("백테스트 코드 편집기의 글자는 끌어서 선택된다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.locator(".bt-headline-title")).toBeVisible();
  await page.getByRole("group", { name: "전략", exact: true }).getByRole("button", { name: "전략 코드" }).click();
  const line = page.getByRole("textbox", { name: "전략 코드" }).locator(".cm-line").filter({ hasText: /\S{4}/ }).first();
  await expect(line).toBeVisible();
  const text = (await line.textContent())!;
  const selected = (await dragAcross(page, line)).trim();
  expect(selected.length).toBeGreaterThan(3);
  expect(text).toContain(selected);
});
