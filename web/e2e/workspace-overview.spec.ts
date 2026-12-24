import path from "node:path";
import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, expect, type Scenario, test } from "./harness";

const SHOTS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 40 };
const SECOND_LAYOUT = "01900000-0000-7000-8000-000000000902";

test.use({ clockStart: "20261109100000", actionTimeout: 10_000, viewport: { width: 1600, height: 950 } });

const trigger = (page: Page) => page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^레이아웃:/ });
const overview = (page: Page) => page.getByRole("dialog", { name: "작업 화면 펼쳐 보기" });
const card = (page: Page, id: string) => overview(page).locator(`[data-layout-card="${id}"]`);
const picture = (page: Page) => overview(page).locator(`[data-layout-picture="${SECOND_LAYOUT}"]`);
const chart = (id: string): LayoutWindow => ({ id, kind: "chart", link: "a", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS });

function seed(scenario: Scenario) {
  const base = scenario.documents.layout();
  const windows: LayoutWindow[] = [chart("cell-0"), chart("cell-1"), { id: "watchlist", kind: "watchlist", link: "a" }, { id: "screener", kind: "screener", link: "a" }];
  scenario.documents.saveLayout({
    ...base,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.72, h: 1 },
          "cell-1": { x: 0.1, y: 0.2, w: 0.4, h: 0.5 },
          watchlist: { x: 0.728, y: 0, w: 0.272, h: 0.495 },
          screener: { x: 0.728, y: 0.505, w: 0.272, h: 0.495 },
        },
        order: ["cell-1", "cell-0", "watchlist", "screener"],
      },
    },
    revision: base.revision + 1,
  });
  scenario.documents.saveLayout({ ...base, id: SECOND_LAYOUT, name: "호가 집중", revision: 1 });
}

async function openOverview(page: Page, scenario: Scenario) {
  seed(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await trigger(page).click();
  await expect(overview(page).getByRole("button", { name: "기본", exact: true })).toBeFocused();
}

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished)));
  await page.screenshot({ path: path.join(SHOTS, `overview-${name}.png`) });
}

test("이름을 고르면 그 레이아웃의 그림으로 바뀌고 지금 화면은 숨는다", async ({ page, scenario }) => {
  await openOverview(page, scenario);
  const plane = page.locator(".workspace-plane");
  await expect(plane).toHaveCSS("opacity", "1");
  await shot(page, "open");
  await card(page, SECOND_LAYOUT).hover();
  await expect(card(page, SECOND_LAYOUT)).toHaveAttribute("data-picked", "");
  await expect(picture(page).locator(".wp").first()).toBeVisible();
  await expect(picture(page)).toHaveCSS("opacity", "1");
  await expect(plane).toHaveCSS("opacity", "0");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await shot(page, "picked");
});

for (const way of ["이름", "그림", "숫자 키"] as const) {
  test(`${way}로 다른 레이아웃을 열면 그 레이아웃이 화면을 채운다`, async ({ page, scenario }) => {
    await openOverview(page, scenario);
    if (way === "이름") await overview(page).getByRole("button", { name: "호가 집중", exact: true }).click();
    else if (way === "숫자 키") await page.keyboard.press("2");
    else {
      await page.keyboard.press("ArrowDown");
      await overview(page).getByRole("button", { name: "호가 집중 레이아웃 열기", exact: true }).click();
    }
    await expect(overview(page)).toBeHidden();
    await expect(trigger(page)).toHaveAccessibleName("레이아웃: 호가 집중");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  });
}

test("단축키로 열고 닫으며 Esc와 빈 곳으로도 닫는다", async ({ page, scenario }) => {
  await openOverview(page, scenario);
  await page.keyboard.press("Backquote");
  await expect(overview(page)).toBeHidden();
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Backquote");
  await expect(overview(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overview(page)).toBeHidden();
  await page.keyboard.press("Backquote");
  await overview(page).getByRole("button", { name: "펼쳐 보기 닫기" }).click({ position: { x: 5, y: 5 } });
  await expect(overview(page)).toBeHidden();
});

for (const look of [
  { name: "light-canvas", theme: "light", mode: "canvas", viewport: { width: 1600, height: 950 } },
  { name: "dark-dock", theme: "dark", mode: "dock", viewport: { width: 1600, height: 950 } },
  { name: "light-narrow", theme: "light", mode: "canvas", viewport: { width: 1280, height: 760 } },
] as const) {
  test(`이름과 그림이 겹치지 않고 작업 영역 안에 들어온다: ${look.name}`, async ({ page, scenario }) => {
    await page.setViewportSize(look.viewport);
    await page.addInitScript((theme) => localStorage.setItem("vally.theme", theme), look.theme);
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: look.mode, theme: look.theme });
    await openOverview(page, scenario);
    await shot(page, `${look.name}-open`);
    const stage = (await overview(page).boundingBox())!;
    const names = (await overview(page).getByRole("group", { name: "레이아웃 목록" }).boundingBox())!;
    const screen = (await overview(page).getByRole("button", { name: "지금 화면으로 돌아가기" }).boundingBox())!;
    expect(names.x).toBeGreaterThanOrEqual(stage.x);
    expect(names.x + names.width).toBeLessThanOrEqual(screen.x);
    expect(screen.x + screen.width).toBeLessThanOrEqual(stage.x + stage.width);
    expect(screen.y + screen.height).toBeLessThanOrEqual(stage.y + stage.height);
  });
}
