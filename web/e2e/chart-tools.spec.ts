import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import type { ChartSettings } from "../src/chart/settings";
import { financialValue } from "../src/chart/financials";
import { financialTest } from "./financial-update-helpers";
import { installChartProbe } from "./chart-probe";
import { installFrameProbe } from "./frame-probe";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, test, withFirstChart } from "./harness";
import { openChartSettings, settingsPanel } from "./chart-settings-menu";
import { openAdd, openSettingsFromLegend, closeGear } from "./indicator-ui";
import { selectOption } from "./select-option";
import { lineDialog } from "./drawing-style";

const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const settingsPopover = settingsPanel;
const colorWindow = (page: Page) => page.getByRole("dialog", { name: "선 색", exact: true });
const legendRow = (page: Page, id: string) => cell(page).locator(`[data-indicator-row="${id}"]`);

function seedMovingAverage(scenario: Scenario) {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = { v: 2, style: "candle", scale: "normal", compare: [], indicators: [
    { id: "ma", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-3"], width: 1 } },
  ], panels: [] };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

async function open(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.addInitScript(installChartProbe);
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const mainSeriesTypes = (page: Page) => page.evaluate(() => window.frameProbe.snapshot().filter((series) => series.data.length > 100).map((series) => series.type));

test("1280x600에서 차트 설정 패널은 화면 안으로 다 들어오고 폭이 340px 이하이다", async ({ page }) => {
  await open(page, { width: 1280, height: 600 });
  await openChartSettings(page);
  await expect(settingsPopover(page)).toBeVisible();
  const popover = (await settingsPopover(page).boundingBox())!;
  expect(popover.width).toBeLessThanOrEqual(340);
  expect(popover.x).toBeGreaterThanOrEqual(0);
  expect(popover.x + popover.width).toBeLessThanOrEqual(1280);
  expect(popover.y).toBeGreaterThanOrEqual(0);
  expect(popover.y + popover.height).toBeLessThanOrEqual(600);
  const expectSegmentInside = async (groupName: "봉 모양" | "가격 축") => {
    const group = settingsPopover(page).locator(".ui-seg").and(settingsPopover(page).getByRole("group", { name: groupName, exact: true }));
    const selected = group.locator("[aria-pressed=true]");
    const groupBox = (await group.boundingBox())!;
    const itemBox = (await selected.boundingBox())!;
    expect(itemBox.x).toBeGreaterThanOrEqual(groupBox.x - 1);
    expect(itemBox.x + itemBox.width).toBeLessThanOrEqual(groupBox.x + groupBox.width + 1);
    expect(itemBox.y - groupBox.y, "plain 고르기의 안쪽 2px").toBeGreaterThanOrEqual(1);
    expect(itemBox.y - groupBox.y, "plain 고르기의 안쪽 2px").toBeLessThanOrEqual(3);
    await expect(selected).toHaveCSS("font-weight", "600");
    expect(await selected.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(await group.evaluate((el) => getComputedStyle(el).backgroundColor));
  };
  await expectSegmentInside("봉 모양");
  await expectSegmentInside("가격 축");
  await expect(settingsPopover(page).getByRole("region", { name: "차트 설정", exact: true })).toBeInViewport();
});

test("차트 설정 패널은 창 너비가 바뀌어도 화면 안에 머문다", async ({ page }) => {
  await open(page, { width: 1280, height: 900 });
  await openChartSettings(page);
  await expect(settingsPopover(page)).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect.poll(async () => {
    const box = (await settingsPopover(page).boundingBox())!;
    return box.x >= 0 && box.x + box.width <= 1000 && box.y >= 0 && box.y + box.height <= 900;
  }).toBe(true);
});

test("봉 모양을 바꾸면 패널이 열린 채 차트에 바로 반영된다", async ({ page }) => {
  await open(page, { width: 1440, height: 900 });
  await expect.poll(() => mainSeriesTypes(page)).not.toContain("Line");
  await openChartSettings(page);
  const style = settingsPopover(page).getByRole("group", { name: "봉 모양", exact: true });
  await style.getByRole("button", { name: "라인", exact: true }).click();
  await expect(settingsPopover(page)).toBeVisible();
  await expect(style.getByRole("button", { name: "라인", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => mainSeriesTypes(page)).toContain("Line");
  await style.getByRole("button", { name: "캔들", exact: true }).click();
  await expect(settingsPopover(page)).toBeVisible();
  await expect.poll(() => mainSeriesTypes(page)).not.toContain("Line");
});

test("지표 더하기 창은 화면 폭과 상관없이 화면 안에 열리고 흐림 필터와 저장용 적용 버튼 없이 주기 일괄 적용만 둔다", async ({ page }) => {
  for (const width of [1440, 1000]) {
    await open(page, { width, height: 900 });
    const dialog = await openAdd(page);
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(340);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await dialog.evaluate((node) => getComputedStyle(node).backdropFilter)).toBe("none");
    await expect(dialog.getByRole("option", { name: "거래량", exact: true })).toHaveAttribute("aria-selected", "true");
    const footer = dialog.locator(".pop-frame-foot");
    await expect(footer.getByText("Enter", { exact: true })).toHaveCount(0);
    await expect(footer.getByRole("button", { name: "적용", exact: true })).toHaveCount(0);
    await expect(footer.getByRole("button", { name: "모든 일봉에 적용", exact: true })).toBeVisible();
    await expect(footer.getByRole("button")).toHaveCount(1);
    await dialog.getByRole("button", { name: "종목 비교", exact: true }).click();
    await expect(dialog.getByRole("listbox", { name: "비교 종목" })).toBeVisible();
    await expect(footer.getByRole("button")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("범례에서 연 지표 설정 패널은 색상표가 기본으로 보이고 색 더 보기로 최근·직접 고르기를 펼치면 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  seedMovingAverage(scenario);
  await open(page, { width: 1440, height: 900 });
  await expect(legendRow(page, "ma")).toContainText("이동평균");
  await openSettingsFromLegend(page, legendRow(page, "ma").getByRole("button", { name: /설정 열기/ }));
  const detail = page.getByRole("dialog", { name: "차트 설정 패널", exact: true }).getByRole("region", { name: "이동평균 설정", exact: true });
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "이동평균 5 색·굵기", exact: true }).click();
  const palette = detail.getByRole("group", { name: "색상표", exact: true });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("button")).toHaveCount(40);
  await expect(detail.getByRole("group", { name: "테마 색", exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: "직접 고르기", exact: true })).toHaveCount(0);
  await detail.getByRole("button", { name: "색 더 보기", exact: true }).click();
  await expect(detail.getByRole("group", { name: "최근 쓴 색상", exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: "직접 고르기", exact: true })).toBeVisible();
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSettingsFromLegend(page, legendRow(page, "ma").getByRole("button", { name: /설정 열기/ }));
  await detail.getByRole("button", { name: "이동평균 5 색·굵기", exact: true }).click();
  await expect(detail.getByRole("button", { name: "직접 고르기", exact: true })).toBeVisible();
});

test("지표와 드로잉에서 연 색 창의 제목이 같다", async ({ page, scenario }) => {
  seedMovingAverage(scenario);
  await open(page, { width: 1440, height: 900 });
  await openSettingsFromLegend(page, legendRow(page, "ma").getByRole("button", { name: /설정 열기/ }));
  const panel = page.getByRole("dialog", { name: "차트 설정 패널", exact: true });
  const detail = panel.getByRole("region", { name: "이동평균 설정", exact: true });
  await detail.getByRole("button", { name: "이동평균 5 색·굵기", exact: true }).click();
  if ((await detail.getByRole("button", { name: "색 더 보기", exact: true }).count()) > 0) await detail.getByRole("button", { name: "색 더 보기", exact: true }).click();
  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  await expect(colorWindow(page)).toBeVisible();
  const indicatorTitle = await colorWindow(page).locator(".pop-frame-title").textContent();
  await page.keyboard.press("Escape");
  await expect(colorWindow(page)).toHaveCount(0);
  await closeGear(page);
  await expect(panel).toHaveCount(0);

  const chart = (await chartOf(cell(page)).boundingBox())!;
  await cell(page).focus();
  await page.keyboard.press("T");
  await page.mouse.move(chart.x + chart.width * 0.76, chart.y + chart.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(chart.x + chart.width * 0.86, chart.y + chart.height * 0.25, { steps: 10 });
  await page.mouse.up();
  await page.getByRole("toolbar", { name: "드로잉 스타일" }).getByRole("button", { name: "선 색·굵기·모양", exact: true }).click();
  await lineDialog(page).getByRole("button", { name: "다른 색 고르기", exact: true }).click();
  await expect(colorWindow(page)).toBeVisible();
  const drawingTitle = await colorWindow(page).locator(".pop-frame-title").textContent();
  expect(indicatorTitle).toBe("선 색");
  expect(drawingTitle).toBe(indicatorTitle);
  const topbar = (await toolbar(page).boundingBox())!;
  expect((await colorWindow(page).boundingBox())!.y).toBeGreaterThanOrEqual(topbar.y + topbar.height);
});

test.describe("차트 도구 후속", () => {
  test.use({ clockStart: "20261109100030" });

  const MOVING_AVERAGE = { id: "ma", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } } satisfies ChartSettings["indicators"][number];

  function seedFollowup(scenario: Scenario, over: Partial<ChartSettings>, period: "D" | "Y" = "D") {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chartSettings = { v: 2, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], ...over };
    scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period, chartSettings }) });
  }

  async function openFollowup(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  }

  const rail = (page: Page) => page.getByRole("navigation", { name: "드로잉 도구", exact: true });

  async function holdAndReleaseOutside(page: Page, button: Locator, menu: Locator) {
    const box = await button.boundingBox();
    if (!box) throw new Error("누를 버튼이 없습니다");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(menu).toBeVisible();
    await page.mouse.move(box.x + box.width + 400, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }

  test("길게 눌러 그룹 메뉴를 연 뒤 버튼 밖에서 놓아도 다음 키보드 활성화가 먹는다", async ({ page, scenario }) => {
    seedFollowup(scenario, {});
    await openFollowup(page);
    const group = rail(page).locator(".draw-group").filter({ has: page.getByRole("button", { name: "선 도구 펼치기", exact: true }) });
    const tool = group.locator("button[aria-haspopup=menu]").first();
    await expect(tool).toHaveAttribute("aria-pressed", "false");
    await holdAndReleaseOutside(page, tool, page.getByRole("menu", { name: "선 도구", exact: true }));
    await tool.focus();
    await page.keyboard.press("Enter");
    await expect(tool).toHaveAttribute("aria-pressed", "true");

    const magnet = rail(page).getByRole("button", { name: "자석", exact: true });
    const before = await magnet.getAttribute("data-strength");
    await holdAndReleaseOutside(page, magnet, page.getByRole("menu", { name: "자석 세기", exact: true }));
    await magnet.focus();
    await page.keyboard.press("Enter");
    await expect(magnet).not.toHaveAttribute("data-strength", before ?? "");
  });

  financialTest("재무 상태 팝오버는 줄 표로 보이고 날짜는 YYYY-MM-DD HH:MM이다", async ({ page, scenario, financial }) => {
    seedFollowup(scenario, { indicators: [{ id: "revenue", spec: { kind: "revenue" }, panel: "revenue", visible: true, style: { colors: ["ind-2"], width: 1 } }], panels: [{ id: "revenue", stretch: 0.3 }] }, "Y");
    await openFollowup(page);
    const row = cell(page).locator('[data-indicator-row="revenue"]');
    await expect(row).toContainText("확인 완료");
    await row.locator("summary").click();
    await selectOption(row.getByRole("combobox", { name: "보고기간 자료" }), { index: 1 });
    const table = row.locator("details dl");
    await expect(table).toBeVisible();
    const lines = table.locator(":scope > div");
    await expect.poll(() => lines.count()).toBeGreaterThan(3);
    const cells = await lines.evaluateAll((divs) => divs.map((div) => ({ tags: Array.from(div.children).map((child) => child.tagName), name: div.querySelector("dt")?.textContent ?? "" })));
    for (const line of cells) {
      expect(line.tags).toEqual(["DT", "DD"]);
      expect(line.name.trim()).not.toBe("");
    }
    const report = financial.page("005930", "Y").series.find((series) => series.metric === "revenue")!.points[0]!;
    const input = report.inputs[0]!;
    const valueOf = (name: string) => lines.filter({ has: page.locator("dt").getByText(name, { exact: true }) }).locator("dd").first();
    await expect(valueOf("표시값")).toHaveText(report.value === null ? "—" : financialValue(report.value, "revenue", report.currency));
    await expect(valueOf("공시일")).toHaveText(input.disclosedAt ?? "미확인");
    await expect(valueOf("접수번호")).toHaveText(input.receipt ?? "미확인");
    await expect(valueOf("조회")).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    await expect(table).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    await expect(table).not.toContainText(/오전|오후/);
  });

  test("비교 종목 줄 버튼은 24px이다", async ({ page, scenario }) => {
    seedFollowup(scenario, { compare: ["006400"], indicators: [MOVING_AVERAGE] });
    await openFollowup(page);
    const compareRow = cell(page).locator('[data-compare-row="006400"]');
    const indicatorRow = cell(page).locator('[data-indicator-row="ma"]');
    await expect(compareRow).toBeVisible();
    await compareRow.hover();
    const buttons = compareRow.locator("button");
    await expect(buttons).not.toHaveCount(0);
    for (const box of await buttons.evaluateAll((all) => all.map((button) => button.getBoundingClientRect().toJSON() as DOMRect))) {
      expect(box.width).toBe(24);
      expect(box.height).toBe(24);
    }
    await indicatorRow.hover();
    const token = indicatorRow.locator("[data-indicator-token]").first();
    await expect(token).toHaveCSS("text-decoration-style", "dotted");
    await token.hover();
    await expect(token).toHaveCSS("text-decoration-style", "solid");
    await indicatorRow.hover();
    const indicatorButton = await indicatorRow.locator('button[data-indicator-command="toggle"]').boundingBox();
    expect(indicatorButton?.width).toBe(18);
    expect(indicatorButton?.height).toBe(18);
    expect(await indicatorRow.evaluate((el) => el.getBoundingClientRect().height)).toBe(20);
  });

  test("축 방식 콤보는 일반·로그·%이고 단축키를 Kbd로 보인다", async ({ page, scenario }) => {
    seedFollowup(scenario, {});
    await openFollowup(page);
    await cell(page).getByRole("combobox", { name: "가격축 방식" }).click();
    const menu = page.getByRole("menu", { name: "가격축 방식", exact: true });
    const options = menu.getByRole("menuitemradio");
    await expect(options).toHaveCount(3);
    const shown = await options.evaluateAll((items) => items.map((item) => {
      const spans = Array.from(item.querySelectorAll(":scope > span"));
      const kbd = item.querySelector(":scope > kbd");
      return { label: item.querySelector("[data-menu-label]")?.textContent ?? "", hint: spans.at(-1)?.textContent ?? "", kbd: kbd?.textContent ?? null, kbdLast: item.lastElementChild === kbd };
    }));
    expect(shown.map((option) => option.label)).toEqual(["일반", "로그", "%"]);
    const log = shown[1]!;
    expect(log.kbd).toBe("L");
    expect(log.kbdLast).toBe(true);
    for (const option of shown) {
      expect(option.hint).not.toBe("");
      if (option.kbd) expect(option.hint).not.toContain(option.kbd);
    }
  });
});
