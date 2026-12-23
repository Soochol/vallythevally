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
const search = (page: Page) => overview(page).getByRole("textbox", { name: "창 찾기·더하기" });
const picker = (page: Page) => overview(page).getByRole("menu", { name: "창 더하기" });
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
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
  await page.goto("/");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await trigger(page).click();
  await expect(search(page)).toBeFocused();
}

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished)));
  await page.screenshot({ path: path.join(SHOTS, `overview-${name}.png`) });
}

test("펼치면 가려진 창이 아래로 빠져나오고 누른 창이 맨 앞으로 온다", async ({ page, scenario }) => {
  await openOverview(page, scenario);
  const plane = await frame(page, "cell-0").boundingBox();
  await expect.poll(async () => (await frame(page, "cell-1").boundingBox())!.y).toBeGreaterThan(plane!.y);
  await expect.poll(async () => {
    const covered = (await frame(page, "cell-1").boundingBox())!;
    const front = (await frame(page, "cell-0").boundingBox())!;
    return covered.y >= front.y + front.height;
  }).toBe(true);
  await shot(page, "open");
  await overview(page).getByRole("button", { name: "차트 2", exact: true }).click();
  await expect(overview(page)).toBeHidden();
  await expect(frame(page, "cell-1")).toHaveAttribute("data-front", "");
  await expect(trigger(page)).toBeVisible();
});

test("이름을 치고 방향키로 고른 창을 Enter로 더하면 펼친 채로 자리에 앉는다", async ({ page, scenario }) => {
  await openOverview(page, scenario);
  await search(page).click();
  await expect(picker(page)).toBeVisible();
  await shot(page, "picker");
  await search(page).fill("고래");
  await expect(picker(page).getByRole("menuitem", { name: "고래 체결" })).toHaveAttribute("data-picked", "");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();
  await expect(overview(page)).toBeVisible();
  await expect(page.locator('[data-canvas-window][data-kind="whale"]')).toHaveCount(1);
  await expect(overview(page).getByRole("button", { name: "고래 체결", exact: true })).toBeVisible();
  await shot(page, "added");
  await page.keyboard.press("Escape");
  await expect(overview(page)).toBeHidden();
});

test("옆으로 넘겨 다른 레이아웃을 열면 그 레이아웃이 화면을 채운다", async ({ page, scenario }) => {
  await openOverview(page, scenario);
  await page.keyboard.press("ArrowRight");
  const card = overview(page).locator(`[data-layout-card="${SECOND_LAYOUT}"]`);
  await expect(card).toHaveAttribute("data-centered", "");
  await expect(card.locator(".wp").first()).toBeVisible();
  await shot(page, "browse");
  await card.getByRole("button", { name: "열기", exact: true }).click();
  await expect(overview(page)).toBeHidden();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 호가 집중");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
});

test("단축키로 열고 닫으며 Esc는 판을 먼저 닫는다", async ({ page, scenario }) => {
  await openOverview(page, scenario);
  await overview(page).getByRole("button", { name: "창 더하기", exact: true }).click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toBeHidden();
  await expect(overview(page)).toBeVisible();
  await page.keyboard.press("Backquote");
  await expect(overview(page)).toBeHidden();
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Backquote");
  await expect(overview(page)).toBeVisible();
});

for (const look of [
  { name: "light-canvas", theme: "light", mode: "canvas", viewport: { width: 1600, height: 950 } },
  { name: "dark-dock", theme: "dark", mode: "dock", viewport: { width: 1600, height: 950 } },
  { name: "light-narrow", theme: "light", mode: "canvas", viewport: { width: 1280, height: 760 } },
] as const) {
  test(`판이 작업 영역 안에 들어온다: ${look.name}`, async ({ page, scenario }) => {
    await page.setViewportSize(look.viewport);
    await page.addInitScript((theme) => localStorage.setItem("vally.theme", theme), look.theme);
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: look.mode, theme: look.theme });
    await openOverview(page, scenario);
    await shot(page, `${look.name}-open`);
    await search(page).click();
    await expect(picker(page)).toBeVisible();
    await shot(page, `${look.name}-picker`);
    const stage = (await overview(page).boundingBox())!;
    await expect.poll(async () => {
      const panel = (await picker(page).boundingBox())!;
      return panel.x >= stage.x && panel.y >= stage.y && panel.x + panel.width <= stage.x + stage.width;
    }).toBe(true);
    const names = (await picker(page).getByRole("group").last().boundingBox())!;
    const panel = (await picker(page).boundingBox())!;
    expect(names.x + names.width).toBeLessThanOrEqual(panel.x + panel.width);
  });
}

test("Shift를 누른 채 고르면 판을 열어 두고 여러 창을 이어 더한다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname.endsWith("/trades"), { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await trigger(page).click();
  await overview(page).getByRole("button", { name: "창 더하기", exact: true }).click();
  await picker(page).getByRole("menuitem", { name: "체결", exact: true }).click({ modifiers: ["Shift"] });
  await expect(page.locator('[data-window-kind="trades"]')).toHaveCount(1);
  await expect(picker(page)).toBeVisible();
  await search(page).fill("ㅊㄱ");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+Enter");
  await expect(page.locator('[data-window-kind="trades"]')).toHaveCount(2);
  await expect(picker(page)).toBeVisible();
});
