import type { Page } from "@playwright/test";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { cell, chartPeriods, expect, test, withFirstChart, pollSaved } from "./harness";
import { openAdd, openSettingsFromLegend } from "./indicator-ui";

test.use({ clockStart: "20261109100030", viewport: { width: 1440, height: 900 } });

const chartMenu = (page: Page) => page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
const drawings = (page: Page) => cell(page).locator("[data-drawings]").evaluate((node) => JSON.parse((node as HTMLElement).dataset.drawings ?? "[]") as { tool: string }[]);

async function open(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openChartMenu(page: Page, across = 0.4, down = 0.45) {
  const box = (await cell(page).boundingBox())!;
  await page.mouse.click(box.x + box.width * across, box.y + box.height * down, { button: "right" });
  await expect(chartMenu(page)).toBeVisible();
}

test("차트 우클릭은 헤더·커서 액션·시점·이미지 순서로 보이고 축 자동 맞춤과 빈 드로잉 블록은 숨기며 도형이 생기면 드로잉 블록을 연다", async ({ page }, info) => {
  await open(page);
  await openChartMenu(page, 0.9);
  await expect(chartMenu(page).locator(".pop-frame-title")).toHaveText(/^[\d,]+$/);
  await expect(chartMenu(page).locator(".pop-frame-aside")).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
  await expect(chartMenu(page).getByRole("menuitem", { name: /차트에서 보기/ })).toHaveCount(0);
  await expect(chartMenu(page).getByRole("menuitem", { name: "축 자동 맞춤" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openChartMenu(page);
  await expect(chartMenu(page).locator(".pop-frame-title")).toHaveText(/^[\d,]+$/);
  await expect(chartMenu(page).getByRole("presentation")).toHaveCount(0);
  await expect(chartMenu(page).getByRole("separator")).toHaveCount(2);
  await expect(chartMenu(page).locator("[data-menu-icon] svg")).toHaveCount(5);
  await expect(chartMenu(page).getByRole("menuitem")).toHaveText([/이 가격에 수평선/, /관심종목에 넣기/, /이 날로 과거 보기 · \d{4}-\d{2}-\d{2}/, /차트 이미지 복사/, /차트 이미지 내려받기/]);
  await expect(chartMenu(page).getByRole("menuitem", { name: "붙여넣기" })).toHaveCount(0);
  await expect(chartMenu(page)).not.toContainText(/드로잉/);
  await expect(chartMenu(page).getByRole("menuitemcheckbox")).toHaveCount(0);
  await expect(chartMenu(page).getByRole("menuitem", { name: /드로잉 모두 지우기/ })).toHaveCount(0);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: info.outputPath("1440-chart-menu.png") });

  await chartMenu(page).getByRole("menuitem", { name: /이 가격에 수평선/ }).click();
  await expect.poll(async () => (await drawings(page)).map((d) => d.tool)).toEqual(["hline"]);

  await openChartMenu(page, 0.4, 0.6);
  await expect(chartMenu(page)).toContainText("드로잉 1개");
  await expect(chartMenu(page).getByRole("menuitem", { name: /일봉 드로잉 모두 지우기/ })).toBeEnabled();
  await chartMenu(page).getByRole("menuitem", { name: /관심종목에 넣기/ }).click();
  const singleGroupPicker = page.getByRole("menu", { name: /관심종목에 넣기$/ });
  await expect(singleGroupPicker).toBeVisible();
  await singleGroupPicker.getByRole("menuitemcheckbox").first().click();
  await expect(page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code='005930']")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(chartMenu(page)).toHaveCount(0);
  await openChartMenu(page, 0.4, 0.6);
  await expect(chartMenu(page).getByRole("menuitem", { name: /관심종목에 넣기/ })).toBeEnabled();
  await chartMenu(page).getByRole("menuitem", { name: /일봉 드로잉 모두 지우기/ }).click();
  await expect.poll(async () => (await drawings(page)).length).toBe(0);

  await openChartMenu(page, 0.4, 0.6);
  await expect(chartMenu(page)).not.toContainText(/드로잉/);
});

test("차트 우클릭 관심종목에 넣기가 목록 피커를 열고 메모 묶음은 보이지 않는다", async ({ scenario, page }) => {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "L1", name: "반도체", symbols: ["000660"], groups: [{ id: "g1", name: "장비메모", symbols: ["000660"] }] },
      { id: "L2", name: "AI", symbols: [], groups: [{ id: "g2", name: "모델메모", symbols: [] }] },
    ],
  });
  await open(page);
  await openChartMenu(page, 0.4, 0.5);
  await chartMenu(page).getByRole("menuitem", { name: /관심종목에 넣기/ }).click();
  const picker = page.getByRole("menu", { name: /관심종목에 넣기$/ });
  await expect(picker).toBeVisible();
  await expect(picker.getByText("그룹 없음")).toHaveCount(0);
  await expect(picker.getByText("장비메모")).toHaveCount(0);
  await expect(picker.getByText("모델메모")).toHaveCount(0);
  await picker.getByRole("menuitemcheckbox", { name: /^AI/ }).click();
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols])).toEqual([
    ["반도체", ["000660"]],
    ["AI", ["005930"]],
  ]);
  await picker.getByRole("menuitemcheckbox", { name: /^AI/ }).click();
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols])).toEqual([
    ["반도체", ["000660"]],
    ["AI", []],
  ]);
  await picker.getByRole("menuitemcheckbox", { name: /^AI/ }).click();
  await expect(chartMenu(page).getByRole("menuitem", { name: /관심종목에 넣기/ })).toContainText("AI");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(chartMenu(page)).toHaveCount(0);

  await openChartMenu(page, 0.4, 0.5);
  const watchItem = chartMenu(page).getByRole("menuitem", { name: /관심종목에 넣기/ });
  await expect(watchItem).toBeEnabled();
  await expect(watchItem).toContainText("AI");
});

test("분봉 버튼은 마지막 분봉으로 바로 바꾸고, 분봉일 때 다시 누르면 단축키를 적은 세로 목록을 연다", async ({ scenario, page }, info) => {
  await open(page);
  const periods = chartPeriods(page);
  const minutes = periods.getByRole("button", { name: "분봉", exact: true });
  const menu = page.getByRole("menu", { name: "분봉", exact: true });
  await expect(minutes).toHaveText("3분");
  await expect(minutes).toHaveAttribute("aria-pressed", "false");
  await minutes.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 3분$/);
  await expect(minutes).toHaveText("3분");
  await expect(minutes).toHaveAttribute("aria-pressed", "true");
  await expect(menu).toBeHidden();

  await minutes.click();
  await expect(menu).toBeVisible();
  const items = menu.getByRole("menuitemradio");
  await expect(items).toHaveText(["1분1", "3분2", "5분3", "10분4", "15분5", "30분6", "60분7", "120분8", "240분9"]);
  await expect(menu.getByRole("menuitemradio", { name: "3분", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemradio", { name: "30분", exact: true })).toHaveAttribute("aria-keyshortcuts", "6");
  await expect(menu.getByRole("menuitemcheckbox")).toHaveCount(0);
  const boxes = await Promise.all((await items.all()).map((item) => item.boundingBox()));
  for (const [i, box] of boxes.entries()) {
    expect(box!.x).toBe(boxes[0]!.x);
    if (i > 0) expect(box!.y).toBeGreaterThan(boxes[i - 1]!.y + box!.height / 2);
  }
  expect(await menu.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: info.outputPath("1440-minute-menu.png") });
  await menu.getByRole("menuitemradio", { name: "10분", exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(cell(page)).toHaveAttribute("aria-label", / 10분$/);
  await expect(minutes).toHaveText("10분");

  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(minutes).toHaveText("10분");
  await expect(minutes).toHaveAttribute("aria-pressed", "false");
  await minutes.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 10분$/);
  await expect(minutes).toHaveText("10분");
  await expect(menu).toBeHidden();

  await page.keyboard.press("Digit7");
  await expect(cell(page)).toHaveAttribute("aria-label", / 60분$/);
  await expect(minutes).toHaveText("60분");
  await page.keyboard.press("KeyD");
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
  await expect(minutes).toHaveText("60분");
  await pollSaved(async () => scenario.documents.uiState().lastMinute).toBe("60m");
  await page.reload();
  await expect(minutes).toHaveText("60분");
  await minutes.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 60분$/);
  await expect(minutes).toHaveText("60분");
});

test("옛 저장값의 고정 분봉은 꺼내지 않고 버리며, 열 때 활성 칸의 분봉을 마지막 분봉으로 저장한다", async ({ scenario, page }) => {
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, pinnedMinutes: ["5m", "60m"], recentSymbols: ["005930"], revision: state.revision + 1 });
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "10m" }) });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const periods = chartPeriods(page);
  const minutes = periods.getByRole("button", { name: "분봉", exact: true });
  await expect(periods.getByRole("button")).toHaveText(["10분", "일", "주", "월", "분기", "년"]);
  await expect(minutes).toHaveAttribute("aria-pressed", "true");
  await pollSaved(async () => scenario.documents.uiState().lastMinute).toBe("10m");
  expect(scenario.documents.uiState()).not.toHaveProperty("pinnedMinutes");
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
  await expect(minutes).toHaveText("10분");
  await expect(minutes).toHaveAttribute("aria-pressed", "false");
  await minutes.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 10분$/);
  await expect(minutes).toHaveText("10분");
});

test("지표 설정은 색 격자·굵기 견본·기간을 차트 설정 패널에 두고 바로 적용하며 숨기고 지운다", async ({ scenario, page }, info) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { chartSettings: { ...SAVED_CHART_BASE_SETTINGS, indicators: [], panels: [] } }),
  });
  await open(page);
  await openAdd(page);
  await page.keyboard.type("이평 9");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await openSettingsFromLegend(page, cell(page).getByRole("button", { name: "이동평균 9 설정 열기", exact: true }));
  const panel = page.getByRole("dialog", { name: "차트 설정 패널", exact: true });
  const settings = panel.getByRole("region", { name: "이동평균 설정", exact: true });
  await settings.getByRole("button", { name: "이동평균 9 색·굵기", exact: true }).click();
  await expect(settings.getByRole("group", { name: "색상표" }).getByRole("button")).toHaveCount(40);
  await expect(settings.getByRole("button", { name: "직접 고르기", exact: true })).toHaveCount(0);
  await settings.getByRole("button", { name: "색 더 보기", exact: true }).click();
  await expect(settings.getByRole("button", { name: "직접 고르기", exact: true })).toBeVisible();
  const mint = settings.getByRole("button", { name: "청록 #00A993", exact: true });
  await mint.click();
  await expect(mint).toHaveAttribute("aria-pressed", "true");
  await expect(settings.getByRole("group", { name: "선 색", exact: true })).toContainText("#00A993");
  await settings.getByRole("group", { name: "굵기", exact: true }).getByRole("button", { name: "3", exact: true }).click();
  await settings.locator('input[data-field="period"]').last().fill("25");
  await expect(cell(page).getByRole("button", { name: "이동평균 25 설정 열기", exact: true })).toBeVisible();
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: info.outputPath("1440-indicator-settings.png") });
  await expect(page.getByRole("dialog")).toHaveCount(1);

  await settings.getByRole("button", { name: "지표 숨기기", exact: true }).last().click();
  await expect(settings.getByRole("button", { name: "지표 보이기", exact: true })).toHaveAttribute("aria-pressed", "true");
  await settings.getByRole("button", { name: "지표 지우기", exact: true }).last().click();
  await expect(settings.getByRole("button", { name: "이동평균 25 색·굵기", exact: true })).toHaveCount(0);
  await expect(cell(page).getByRole("button", { name: "이동평균 25 설정 열기", exact: true })).toHaveCount(0);
});
