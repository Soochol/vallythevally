import type { Page } from "@playwright/test";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test, withFirstChart } from "./harness";
import { closeAdd, openAdd, openGearDetail } from "./indicator-ui";

const LIBRARY_PATH = "/api/setup/custom-indicators";
const MEAN: CustomIndicator = { id: "mean", name: "내 평균선", source: 'plot(sma(close, 10), "평균")', look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };

function library(scenario: Scenario, ...initial: CustomIndicator[]) {
  const held = new Map(initial.map((document) => [document.id, document]));
  const reads: Page[] = [];
  scenario.on((url) => url.pathname === LIBRARY_PATH, (request) => {
    reads.push(request.frame().page());
    return { body: [...held.values()] };
  });
  scenario.on((url) => url.pathname.startsWith(`${LIBRARY_PATH}/`), (request) => {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/").at(-1)!);
    if (request.method() === "DELETE") {
      held.delete(id);
      return { status: 204 };
    }
    const document = { ...request.postDataJSON(), updatedAt: 1 } as CustomIndicator;
    held.set(id, document);
    return { body: document };
  });
  return { held, readsOf: (page: Page) => reads.filter((reader) => reader === page).length };
}

function drawMean(scenario: Scenario): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      chartSettings: {
        v: 2, style: "candle", scale: "normal", compare: [], panels: [],
        indicators: [{ id: "c1", spec: { kind: "custom", indicatorId: MEAN.id, params: {}, definition: null }, panel: "price", visible: true, style: { colors: [], width: 1, plots: {} } }],
      },
    }),
  });
}

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const setVisibility = (page: Page, value: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);

const drawn = (page: Page) => cell(page).locator("[data-indicator-row]").filter({ hasText: MEAN.name });

test("다른 탭에서 고치고 지우고 되살린 내 지표가 돌아온 탭의 차트에 새로고침 없이 나온다", async ({ page, scenario, context }) => {
  const { held } = library(scenario, MEAN);
  drawMean(scenario);
  await open(page);
  await expect(drawn(page)).toContainText("평균");
  const other = await context.newPage();
  await open(other);

  await setVisibility(page, "hidden");
  const detail = await openGearDetail(other, MEAN.name);
  await detail.getByRole("button", { name: "코드 열기" }).click();
  const panel = other.getByRole("complementary", { name: "지표 코드 판" });
  await panel.getByRole("textbox", { name: "지표 코드" }).fill('plot(sma(close, 10), "고친 선")');
  await pollSaved(() => held.get(MEAN.id)?.source).toContain("고친 선");
  await panel.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(drawn(page)).not.toContainText("고친 선");
  await setVisibility(page, "visible");
  await expect(drawn(page)).toContainText("고친 선");

  await setVisibility(page, "hidden");
  await (await openGearDetail(other, MEAN.name)).getByRole("button", { name: "지우기", exact: true }).click();
  await pollSaved(() => held.size).toBe(0);
  await expect(drawn(page)).toHaveCount(1);
  await setVisibility(page, "visible");
  await expect(drawn(page)).toHaveCount(0);

  await setVisibility(page, "hidden");
  await other.keyboard.press("Control+z");
  await pollSaved(() => held.size).toBe(1);
  await expect(drawn(page)).toHaveCount(0);
  await setVisibility(page, "visible");
  await expect(drawn(page)).toContainText("고친 선");
});

test("두 탭이 함께 보이면 고친 코드가 저장되는 대로 다른 탭의 차트에 나온다", async ({ page, scenario, context }) => {
  library(scenario, MEAN);
  drawMean(scenario);
  await open(page);
  const other = await context.newPage();
  await open(other);
  await (await openGearDetail(other, MEAN.name)).getByRole("button", { name: "코드 열기" }).click();
  await other.getByRole("complementary", { name: "지표 코드 판" }).getByRole("textbox", { name: "지표 코드" }).fill('plot(sma(close, 10), "고친 선")');
  await expect(drawn(page)).toContainText("고친 선");
});

test("내 지표를 쓰지 않으면 지표 목록을 열어 본 뒤에도 탭으로 돌아올 때 내 지표를 요청하지 않는다", async ({ page, scenario }) => {
  const { readsOf } = library(scenario);
  await open(page);
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  expect(readsOf(page)).toBe(0);

  await openAdd(page);
  await pollSaved(() => readsOf(page)).toBe(1);
  await closeAdd(page);
  for (let visit = 0; visit < 3; visit += 1) {
    await setVisibility(page, "hidden");
    await setVisibility(page, "visible");
  }
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/ui-state");
  await page.evaluate(() => fetch("/api/ui-state"));
  await answered;
  expect(readsOf(page)).toBe(1);
});
