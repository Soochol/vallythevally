import type { Locator, Page } from "@playwright/test";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { cell, DEFAULT_LAYOUT_ID, expect, expectSaved, openChart, saveLayout, test, type Scenario } from "./harness";
import { addDialog, legendCard, openAdd } from "./indicator-ui";
import { layoutTrigger } from "./workspace-overview";
import { fillCode } from "./code-editor";

const panel = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const code = (page: Page) => panel(page).getByRole("textbox", { name: "지표 코드" });
const stage = (page: Page) => page.locator("[data-code-stage]");
const valueOf = (page: Page, line: number) => panel(page).locator(`.ci-value[data-line="${line}"]`);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

function library(scenario: Scenario): void {
  const held = new Map<string, CustomIndicator>();
  scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [...held.values()] }));
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => {
    const document = { ...request.postDataJSON(), updatedAt: 1 } as CustomIndicator;
    held.set(document.id, document);
    return { body: document };
  });
}

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function startNew(page: Page): Promise<void> {
  await openAdd(page);
  await addDialog(page).getByRole("button", { name: "새로 만들기" }).click();
  await expect(code(page)).toBeVisible();
}

const close = (page: Page) => panel(page).getByRole("button", { name: "닫기", exact: true }).click();

async function savedArrangement(page: Page, scenario: Scenario): Promise<string> {
  await saveLayout(page);
  await expectSaved(page);
  const { windows, placement } = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  return JSON.stringify({ windows, placement });
}

const onTop = (target: Locator) =>
  target.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });

for (const mode of ["dock", "canvas"] as const) {
  test(`${mode}: 코드 판이 열리면 차트가 왼쪽에 가려지지 않고 서며, 닫으면 처음 자리로 돌아오고 배치는 그대로다`, async ({ page, scenario }) => {
    library(scenario);
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: mode });
    await open(page);
    const saved = await savedArrangement(page, scenario);
    const before = await boxOf(cell(page));

    await expect(page.locator(".canvas-workspace")).toHaveCount(mode === "canvas" ? 1 : 0);

    await startNew(page);
    for (const [width, height] of [[1280, 720], [1600, 900]] as const) {
      await page.setViewportSize({ width, height });
      await expect.poll(async () => {
        const [chart, sheet, held] = [await boxOf(cell(page)), await boxOf(panel(page)), await boxOf(stage(page))];
        return { stage: held.x, inside: chart.x >= held.x && chart.x + chart.width <= sheet.x && chart.y + chart.height <= held.y + held.height, wide: chart.width > width / 2 - 40, half: Math.abs(held.width - sheet.width) <= 1 };
      }).toEqual({ stage: 8, inside: true, wide: true, half: true });
      expect(await onTop(cell(page))).toBe(true);
    }
    await expect(stage(page).getByRole("group", { name: "봉 주기", exact: true })).toBeVisible();
    await expect(stage(page).locator('[data-head-slot="title"]')).not.toBeEmpty();
    await expect(page.getByRole("group", { name: "봉 주기", exact: true })).toHaveCount(1);

    await cell(page).getByRole("button", { name: "이동평균 5 설정 열기" }).click();
    await expect(legendCard(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(legendCard(page)).toBeHidden();

    await close(page);
    await expect(stage(page)).toHaveCount(0);
    await expect.poll(() => boxOf(cell(page))).toEqual(before);
    await expect(page.getByRole("group", { name: "봉 주기", exact: true })).toHaveCount(1);
    expect(await savedArrangement(page, scenario)).toBe(saved);
  });
}

for (const [name, shown, dock] of [
  ["보이지 않던 탭의", false, { root: { kind: "split", dir: "row", ratio: 0.5, first: { kind: "group", id: "g1", tabs: ["watchlist", "cell-0"], active: "watchlist" }, second: { kind: "group", id: "g2", tabs: ["screener"], active: "screener" } }, floats: [] }],
  ["뜬 창의", true, { root: { kind: "split", dir: "row", ratio: 0.5, first: { kind: "group", id: "g1", tabs: ["watchlist"], active: "watchlist" }, second: { kind: "group", id: "g2", tabs: ["screener"], active: "screener" } }, floats: [{ window: "cell-0", rect: { x: 0.45, y: 0.12, w: 0.4, h: 0.5 } }] }],
] as const) {
  test(`${name} 차트도 무대에 서서 그려지고, 닫으면 처음 모습으로 돌아간다`, async ({ page, scenario }) => {
    const held = { id: "held", name: "종가", source: 'plot(close, "종가")', look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };
    scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [held] }));
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows = [...layout.windows.filter((window) => window.id === "cell-0"), { id: "watchlist", link: null, kind: "watchlist" as const }, { id: "screener", link: null, kind: "screener" as const }];
    scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock, canvas: null }, revision: layout.revision + 1 });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(page.locator("[data-dock-group]").first()).toBeVisible();
    await expect(cell(page)).toBeVisible({ visible: shown });
    const before = shown ? await boxOf(cell(page)) : null;

    await page.evaluate(() => sessionStorage.setItem("vally:code-panel-reopen", JSON.stringify({ kind: "mine", id: "held", onChart: false })));
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => onTop(cell(page))).toBe(true);
    const value = valueOf(page, 1).locator("span");
    await expect(value).toHaveText(/\d/);
    const last = await value.innerText();
    const chart = await boxOf(cell(page));
    await page.mouse.move(chart.x + chart.width * 0.25, chart.y + chart.height * 0.4);
    await expect(value).not.toHaveText(last);

    await close(page);
    await expect(stage(page)).toHaveCount(0);
    if (before) await expect.poll(() => boxOf(cell(page))).toEqual(before);
    else await expect(cell(page)).toBeHidden();
  });
}

test("담기만 한 줄도 값과 그래프가 보이고, 십자선을 옮기면 값이 바뀌며, 틀린 줄은 비운다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  await fillCode(code(page), 'a = sma(close, 5)\nb = close > a\nplot(close - a, "차이")\nfill(a, sma(close, 20), "띠")');

  const stored = valueOf(page, 1).locator("span");
  await expect(stored).toHaveText(/\d/);
  await expect(valueOf(page, 1).locator("path").first()).toHaveAttribute("d", /^M/);
  await expect(valueOf(page, 2).locator("span")).toHaveText(/켜짐|꺼짐/);
  await expect(valueOf(page, 3).locator("span")).toHaveText(/\d/);
  await expect(valueOf(page, 4).locator("span")).toHaveText(/\d\s+\d/);
  await expect(valueOf(page, 4).locator("path")).toHaveCount(2);
  const lines = await code(page).locator(".cm-line").all();
  for (const [index, line] of lines.entries()) {
    const [text, value] = [await boxOf(line), await boxOf(valueOf(page, index + 1))];
    expect(Math.abs(text.y - value.y)).toBeLessThanOrEqual(1);
  }

  const last = await stored.innerText();
  const chart = await boxOf(cell(page));
  await page.mouse.move(chart.x + chart.width * 0.25, chart.y + chart.height * 0.4);
  await expect(stored).not.toHaveText(last);
  await expect(valueOf(page, 1).locator("line")).toHaveAttribute("visibility", "visible");
  await page.mouse.move(chart.x + chart.width + 200, chart.y + 10);
  await expect(stored).toHaveText(last);

  const spark = valueOf(page, 1).locator("path").first();
  const shape = await spark.getAttribute("d");
  await page.mouse.move(chart.x + chart.width * 0.3, chart.y + chart.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(chart.x + chart.width * 0.7, chart.y + chart.height * 0.4, { steps: 8 });
  await page.mouse.up();
  await expect(spark).not.toHaveAttribute("d", shape!);
  await page.mouse.move(chart.x + chart.width + 200, chart.y + 10);

  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await code(page).evaluate((content) => content.scrollWidth - content.closest(".cm-scroller")!.clientWidth)).toBeLessThanOrEqual(0);

  await fillCode(code(page), 'a = sma(close, 5)\nplot(clos, "차이")');
  await expect(valueOf(page, 1)).toHaveAttribute("data-stale", "");
  await expect(stored).toHaveText(last);
  await expect(valueOf(page, 2)).toHaveAttribute("data-empty", "");
});

const railCode = (page: Page) => page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: "지표 코드", exact: true });

test("옆 막대의 지표 코드 단추는 처음에는 새 지표를, 그 뒤에는 보던 코드를 열고 다시 누르면 닫는다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await expect(railCode(page)).toHaveAttribute("aria-pressed", "false");
  await railCode(page).click();
  await expect(code(page)).toBeVisible();
  await expect(railCode(page)).toHaveAttribute("aria-pressed", "true");
  expect(await onTop(railCode(page))).toBe(true);
  await fillCode(code(page), 'plot(sma(close, 7), "일곱")');
  await expect(valueOf(page, 1).locator("span")).toHaveText(/\d/);

  await railCode(page).click();
  await expect(panel(page)).toHaveCount(0);
  await railCode(page).click();
  await expect(code(page)).toContainText('plot(sma(close, 7), "일곱")');

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(panel(page)).toHaveCount(0);
  await railCode(page).click();
  await expect(code(page)).toContainText('plot(sma(close, 7), "일곱")');
});

test("코드 판을 연 채 다른 페이지로 가면 판이 닫히고, 그 페이지에는 지표 코드 단추가 없다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await railCode(page).click();
  await expect(code(page)).toBeVisible();
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await rail.getByRole("link", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap/);
  await expect(panel(page)).toHaveCount(0);
  await expect(railCode(page)).toHaveCount(0);
  await rail.getByRole("link", { name: "차트", exact: true }).click();
  await expect(railCode(page)).toHaveAttribute("aria-pressed", "false");
  await expect(panel(page)).toHaveCount(0);
});

test("코드 판을 연 채 작업 화면을 펼치면 판이 닫혀 가리지 않고, 펼친 채 지표 코드를 누르면 판이 열린다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await railCode(page).click();
  await expect(code(page)).toBeVisible();
  const overview = page.getByRole("dialog", { name: "작업 화면 펼쳐 보기" });
  await layoutTrigger(page).click();
  await expect(overview).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await railCode(page).click();
  await expect(code(page)).toBeVisible();
  await expect(overview).toHaveCount(0);
});
