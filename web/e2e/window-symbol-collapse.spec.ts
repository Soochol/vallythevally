import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { kindSpec, WINDOW_KIND_LIST, type WindowKind } from "../src/layout/kinds";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, openChart, test, type Scenario } from "./harness";
import { chartSymbol } from "./chart-head";
import { CLOCK, serveMarketData, useLook } from "./ui-audit-data";
import { CHART_WINDOW, DEFAULT_CLOCK, SCENES, type WindowScene } from "./window-style-scenes";

const VIEWPORT = { width: 1440, height: 900 };
const STAGE = { w: 1320, h: 820 };

interface TargetSpec {
  readonly kind: WindowKind;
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
  { kind: "trades", headSettingsTestId: "trades-settings-button", scene: sceneOf("trades") },
  { kind: "book", headSettingsTestId: "book-settings-button", scene: sceneOf("book") },
  { kind: "program", scene: sceneOf("program") },
  { kind: "brokers", scene: sceneOf("brokers") },
  { kind: "premarket", scene: sceneOf("premarket") },
  { kind: "investors", scene: sceneOf("investors") },
  { kind: "news", scene: NEWS_SCENE },
];

const BODY_SYMBOLS = ["market-symbol-name", "premarket-symbol-name"] as const;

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
  await page.goto("/chart");
  await scene.ready(page, scenario);
  const frame = canvasWindow(page, targetWindow.id);
  await expect(frame).toBeVisible();
  return frame;
}

test("접기 대상 7종이 종목 줄을 접는 창 종류와 정확히 일치한다", () => {
  expect(TARGETS.map((t) => t.kind).sort()).toEqual(WINDOW_KIND_LIST.filter((kind) => kindSpec(kind).collapsesSymbolRow === true).sort());
});

for (const target of TARGETS) {
  test.describe(`머리 종목명 ${target.kind}`, () => {
    test.use({ viewport: VIEWPORT, clockStart: target.scene.clockStart ?? DEFAULT_CLOCK });

    for (const linked of [true, false]) {
      test(`${target.scene.name}: ${linked ? "연결" : "미연결"} 상태에서 종목명은 창 머리에만 한 번 보인다`, async ({ page, scenario }, info) => {
        const frame = await openTarget(page, scenario, target.scene, linked);
        const panel = frame.locator(".window-panel");
        const head = frame.locator("[data-window-header]");
        await expect(head.getByTestId("window-head-symbol")).toBeVisible();
        for (const testId of BODY_SYMBOLS) await expect(panel.getByTestId(testId)).toHaveCount(0);
        if (target.headSettingsTestId) await expect(head.getByTestId(target.headSettingsTestId)).toBeVisible();
        await page.mouse.move(1420, 880);
        if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
          await frame.screenshot({ path: info.outputPath(`${target.kind}-${linked ? "linked" : "unlinked"}.png`), animations: "disabled", caret: "hide" });
        }
      });
    }
  });
}

test.describe("차트 제목·이동평균 범례·그리기 단추", () => {
  test.use({ viewport: VIEWPORT, clockStart: CLOCK });

  test("차트 머리는 종목명으로 시작하고 이동평균 5 20 60 120 한 줄에서 숫자를 누르면 해당 설정이 열린다", async ({ page, scenario }, info) => {
    await useLook(page, "editorial-dark", "compact");
    serveMarketData(scenario);
    await openChart(page, "/chart?symbol=005930");

    await expect(chartSymbol(page)).toHaveAccessibleName("삼성전자");

    const maGroup = cell(page).locator('[data-indicator-group="ma:sma"]');
    await expect(maGroup).toBeVisible();
    await expect(maGroup.locator("[data-indicator-group-name]")).toHaveText("이동평균");
    const items = maGroup.locator("[data-indicator-group-item]");
    await expect(items).toHaveText(["5", "20", "60", "120"]);
    const colors = await items.evaluateAll((buttons) => buttons.map((b) => getComputedStyle(b).color));
    expect(new Set(colors).size).toBe(4);

    await expect(page.getByRole("navigation", { name: "드로잉 도구", exact: true })).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "드로잉 도구", exact: true })).toBeVisible();
    await expect(page.getByTestId("chart-drawing-toggle")).toHaveCount(0);
    await expect(page.locator(".draw-rail-handle")).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "즐겨찾기 빠른 도구" })).toHaveCount(0);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: info.outputPath("workspace-draw-on.png"), animations: "disabled", caret: "hide" });
    }

    await maGroup.getByRole("button", { name: "이동평균 20 설정 열기", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "이동평균", exact: true });
    await expect(panel.getByRole("textbox", { name: "기간", exact: true })).toHaveValue("20");
    await expect(panel.getByRole("button", { name: "선 색·굵기·모양", exact: true })).toBeVisible();
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
      await page.screenshot({ path: info.outputPath("ma20-settings-open.png"), animations: "disabled", caret: "hide" });
    }
  });
});
