import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { parsePlacement } from "../src/layout/placement";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, type Scenario, test, pollSaved } from "./harness";
import { overlapCount, runCommand } from "./fixtures/layout-commands";
import { dragHeadTo } from "./window-grab";
import { layoutTrigger, overview, openOverview, workspaceSettled } from "./workspace-overview";

test.use({ clockStart: "20261109100000", actionTimeout: 10_000 });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 40 };
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
const head = (page: Page, id: string) => page.locator(`[data-window-header="${id}"]`);
const chartWindow = (id: string): LayoutWindow => ({ id, kind: "chart", link: null, symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS });

function seed(scenario: Scenario) {
  const base = scenario.documents.layout();
  scenario.documents.saveLayout({ ...base, windows: ["cell-0", "cell-1", "cell-2"].map(chartWindow), placement: {}, revision: base.revision + 1 });
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("요소가 보이지 않습니다");
  return rect;
}

async function zIndexOf(page: Page, id: string) {
  return Number(await frame(page, id).evaluate((element) => getComputedStyle(element).zIndex));
}

test("겹쳐 가려진 창을 펼쳐 보기에서 눌러 맨 위로 올리고 새로고침 뒤에도 순서를 지킨다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, 3))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(layoutTrigger(page)).toHaveAccessibleDescription("열린 창 3");

  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });
  await dragHeadTo(page, head(page, "cell-2"), { x: target.x + 80, y: target.y + 20 });
  await expect(layoutTrigger(page)).toHaveAccessibleDescription(/가려진 창 \d+/);

  await openOverview(page);
  await expect(overview(page)).toBeVisible();
  await overview(page).getByRole("button", { name: "차트 1", exact: true }).click();
  await expect(overview(page)).toBeHidden();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-front", "");
  expect(await zIndexOf(page, "cell-0")).toBeGreaterThan(await zIndexOf(page, "cell-1"));
  expect(await zIndexOf(page, "cell-0")).toBeGreaterThan(await zIndexOf(page, "cell-2"));
  await page.keyboard.press("Control+s");
  await pollSaved(() => parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement)?.canvas?.order.at(-1)).toBe("cell-0");

  await page.reload();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-front", "");
});

test("펼쳐 보기의 핀·닫기 단추와 명령 찾기의 가지런히 놓기가 동작한다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });

  await expect.poll(() => overlapCount(page)).toBeGreaterThan(0);

  await openOverview(page);
  const row1 = overview(page).locator("[data-window-row=cell-1]");
  await row1.hover();
  await overview(page).getByRole("button", { name: "차트 2 항상 위" }).click();
  await expect(frame(page, "cell-1")).toHaveAttribute("data-always-on-top", "");
  await page.keyboard.press("Escape");
  await workspaceSettled(page);
  await runCommand(page, "가지런히 놓기");
  await expect.poll(() => overlapCount(page)).toBe(0);
  await openOverview(page);

  await overview(page).locator("[data-window-row=cell-2]").hover();
  await overview(page).getByRole("button", { name: "차트 3 닫기" }).click();
  await expect(layoutTrigger(page)).toHaveAccessibleDescription(/^열린 창 2/);
});

test("올리지 않은 창의 보이지 않는 닫기 단추 자리를 손가락으로 누르면 닫지 않고 단추만 드러난다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await openOverview(page);
  const acts = overview(page).locator("[data-window-row=cell-2] .ov-window-acts");
  await expect(acts).toHaveCSS("opacity", "0");
  await expect(acts).toHaveCSS("pointer-events", "none");
  const target = await box(acts.getByRole("button", { name: "차트 3 닫기" }));
  const cdp = await page.context().newCDPSession(page);
  const tap = async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await tap();
  await expect(acts).toHaveCSS("opacity", "1");
  await expect(page.locator("[data-canvas-window]")).toHaveCount(3);
  await tap();
  await expect(page.locator("[data-canvas-window]")).toHaveCount(2);
});
