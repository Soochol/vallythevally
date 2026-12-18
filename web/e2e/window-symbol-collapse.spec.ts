import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { WindowKind } from "../src/layout/kinds";
import { SYMBOL_ROW_COLLAPSE_KINDS } from "../src/features/market-window/useSymbolRowCollapsed";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, openChart, test, type Scenario } from "./harness";
import { CLOCK, serveMarketData, useLook } from "./ui-audit-data";
import { CHART_WINDOW, DEFAULT_CLOCK, SCENES, type WindowScene } from "./window-style-scenes";

const VIEWPORT = { width: 1440, height: 900 };
const STAGE = { w: 1320, h: 820 };

interface TargetSpec {
  readonly kind: WindowKind;
  readonly symbolSelector: string;
  readonly headSettingsTestId?: string;
  readonly scene: WindowScene;
}

const sceneOf = (kind: WindowKind): WindowScene => {
  const found = SCENES.find((s) => s.kind === kind && (kind !== "brokers" || s.name === "거래원 기본"));
  if (!found) throw new Error(`장면 없음: ${kind}`);
  return found;
};

const NEWS_SCENE: WindowScene = {
  name: "뉴스",
  kind: "news",
  size: { w: 400, h: 520 },
  window: { id: "news", link: "a", kind: "news" },
  prepare: (_page, scenario) => serveMarketData(scenario),
  ready: async (page) => {
    await expect(page.locator(".news-window [data-testid='news-toolbar']")).toBeVisible();
  },
};

const TARGETS: readonly TargetSpec[] = [
  { kind: "trades", symbolSelector: "[data-testid=market-symbol-name]", headSettingsTestId: "trades-settings-button", scene: sceneOf("trades") },
  { kind: "book", symbolSelector: "[data-testid=market-symbol-head]", headSettingsTestId: "book-settings-button", scene: sceneOf("book") },
  { kind: "program", symbolSelector: "[data-testid=market-symbol-name]", scene: sceneOf("program") },
  { kind: "brokers", symbolSelector: "[data-testid=market-symbol-name]", scene: sceneOf("brokers") },
  { kind: "premarket", symbolSelector: "[data-testid=premarket-symbol-name]", scene: sceneOf("premarket") },
  { kind: "investors", symbolSelector: "[data-testid=market-symbol-name]", scene: sceneOf("investors") },
  { kind: "news", symbolSelector: ".news-title-label", scene: NEWS_SCENE },
];

const clockMs = (clock: string): number =>
  Date.parse(`${clock.slice(0, 4)}-${clock.slice(4, 6)}-${clock.slice(6, 8)}T${clock.slice(8, 10)}:${clock.slice(10, 12)}:${clock.slice(12, 14)}+09:00`);

async function openTarget(page: Page, scenario: Scenario, scene: WindowScene, linked: boolean) {
  await useLook(page, "editorial-dark", "compact");
  await scene.prepare(page, scenario);
  await page.clock.setFixedTime(new Date(clockMs(scene.clockStart ?? DEFAULT_CLOCK)));
  const targetWindow: LayoutWindow = { ...scene.window, link: linked ? "a" : null };
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: [CHART_WINDOW, targetWindow],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [CHART_WINDOW.id]: { x: 0.52, y: 0, w: 0.46, h: 0.7 },
          [targetWindow.id]: { x: 0, y: 0, w: scene.size.w / STAGE.w, h: scene.size.h / STAGE.h },
        },
        order: [CHART_WINDOW.id, targetWindow.id],
      },
    },
    revision: layout.revision + 1,
  });
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, placementMode: "canvas", revision: state.revision + 1 });
  await page.goto("/");
  await scene.ready(page, scenario);
  const frame = canvasWindow(page, targetWindow.id);
  await expect(frame).toBeVisible();
  return frame;
}

test("접기 대상 7종이 SYMBOL_ROW_COLLAPSE_KINDS와 정확히 일치한다", () => {
  expect(TARGETS.map((t) => t.kind).sort()).toEqual([...SYMBOL_ROW_COLLAPSE_KINDS].sort());
});

for (const target of TARGETS) {
  test.describe(`종목 줄 접기 ${target.kind}`, () => {
    test.use({ viewport: VIEWPORT, clockStart: target.scene.clockStart ?? DEFAULT_CLOCK });

    test(`${target.scene.name}: 연결 시 종목 줄이 없다`, async ({ page, scenario }, info) => {
      const linkedFrame = await openTarget(page, scenario, target.scene, true);
      const linkedPanel = linkedFrame.locator(".window-panel");
      const linkedHead = linkedFrame.locator("[data-window-header]");
      await expect(linkedPanel.locator(target.symbolSelector)).toHaveCount(0);
      if (target.headSettingsTestId) {
        await expect(linkedHead.getByTestId(target.headSettingsTestId)).toBeVisible();
      }
      if (target.kind === "book") {
        await expect(linkedPanel.getByTestId("market-symbol-nxt")).toHaveCount(0);
      }
      await page.mouse.move(1420, 880);
      if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
        await linkedFrame.screenshot({ path: info.outputPath(`${target.kind}-linked.png`), animations: "disabled", caret: "hide" });
      }
    });

    test(`${target.scene.name}: 미연결 시 종목 줄이 그대로다`, async ({ page, scenario }, info) => {
      const unlinkedFrame = await openTarget(page, scenario, target.scene, false);
      const unlinkedPanel = unlinkedFrame.locator(".window-panel");
      await expect(unlinkedPanel.locator(target.symbolSelector)).toHaveCount(1);
      await expect(unlinkedPanel.locator(target.symbolSelector)).toBeVisible();
      await page.mouse.move(1420, 880);
      if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
        await unlinkedFrame.screenshot({ path: info.outputPath(`${target.kind}-unlinked.png`), animations: "disabled", caret: "hide" });
      }
    });
  });
}

test.describe("차트 제목·이동평균 범례·그리기 단추", () => {
  test.use({ viewport: VIEWPORT, clockStart: CLOCK });

  test("차트 제목은 차트만 보이고 이동평균 5 20 60 120 한 줄에서 숫자를 누르면 해당 설정이 열린다", async ({ page, scenario }, info) => {
    await useLook(page, "editorial-dark", "compact");
    serveMarketData(scenario);
    await openChart(page, "/?symbol=005930");

    const chartFrame = canvasWindow(page, "cell-0");
    await expect(chartFrame.locator(".window-name")).toHaveText("차트");
    await expect(chartFrame.locator(".window-subject")).toHaveCount(0);

    const maGroup = cell(page).locator('[data-indicator-group="ma:sma"]');
    await expect(maGroup).toBeVisible();
    await expect(maGroup.locator("span").first()).toHaveText("이동평균");
    const items = maGroup.locator("[data-indicator-group-item]");
    await expect(items).toHaveText(["5", "20", "60", "120"]);
    const colors = await items.evaluateAll((buttons) => buttons.map((b) => getComputedStyle(b).color));
    expect(new Set(colors).size).toBe(4);

    await expect(page.getByRole("navigation", { name: "드로잉 도구" })).toHaveCount(0);
    await expect(page.locator(".draw-rail-handle")).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "즐겨찾기 빠른 도구" })).toHaveCount(0);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: info.outputPath("workspace-draw-off.png"), animations: "disabled", caret: "hide" });
    }

    await page.getByTestId("chart-drawing-toggle").first().click();
    await expect(page.getByRole("navigation", { name: "드로잉 도구", exact: true })).toBeVisible();
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: info.outputPath("workspace-draw-on.png"), animations: "disabled", caret: "hide" });
    }

    await maGroup.getByRole("button", { name: "이동평균 20 설정 열기", exact: true }).click();
    const panel = page.getByRole("region", { name: "이동평균 설정", exact: true });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: "이동평균 20 색·굵기", exact: true })).toBeVisible();
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: info.outputPath("ma20-settings-open.png"), animations: "disabled", caret: "hide" });
    }
  });
});
