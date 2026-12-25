import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { parseChartSettings } from "../src/chart/settings";
import { PALETTE_HEX } from "../src/lib/colors";
import { installFrameProbe } from "./frame-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart, type Scenario, saveLayout } from "./harness";
import { chartPoint, drawings, open } from "./drawing-probe";
import { configButton, detailRegion, rightPanel } from "./indicator-ui";
import { openSystemSettings } from "./system-menu";

function seedRsi(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "D",
      chartSettings: {
        v: 2,
        style: "candle",
        scale: "normal",
        indicators: [
          {
            id: "rsi",
            spec: { kind: "rsi", period: 14, signal: null },
            panel: "p2",
            visible: true,
            style: { colors: ["ind-1"], width: 1 },
          },
        ],
        compare: [],
        panels: [{ id: "p2", stretch: 1 }],
      },
    }),
  });
}

test("드로잉 플로팅 툴바 색상 팝오버는 즉시 적용되고 바깥 클릭·닫기·Enter로 확정되며 Esc로 색·불투명도·토글을 복구한다", async ({ page, scenario }) => {
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("R");
  const from = await chartPoint(page, 0.2, 0.3);
  const to = await chartPoint(page, 0.45, 0.55);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  const initialFill = (await drawings(scenario))[0]!.style as { fill: { on: boolean; color: string; opacity: number } };
  const bar = page.getByRole("toolbar", { name: "드로잉 스타일", exact: true });

  await bar.getByRole("button", { name: "선 색 선택", exact: true }).click();
  const linePicker = page.getByRole("dialog", { name: "선 색", exact: true });
  await expect(linePicker.getByRole("button", { name: "취소", exact: true })).toHaveCount(0);
  await expect(linePicker.getByRole("button", { name: "선택", exact: true })).toHaveCount(0);
  await linePicker.getByRole("button", { name: "빨강 #EE6D76", exact: true }).click();
  await expect(linePicker).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ border: { color: "$pal-red-base" } });

  await page.mouse.click(10, 10);
  await expect(linePicker).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ border: { color: "$pal-red-base" } });

  await bar.getByRole("button", { name: "채움 색 선택", exact: true }).click();
  const fillPicker = page.getByRole("dialog", { name: "채움 색", exact: true });
  await fillPicker.getByRole("button", { name: "청록 #00A993", exact: true }).click();
  await fillPicker.getByRole("slider", { name: "채움 색 불투명도", exact: true }).fill("50");
  await fillPicker.getByRole("switch", { name: "채움 켜기", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({
    fill: { color: "$pal-teal-base", opacity: 0.5, on: false },
  });

  await page.keyboard.press("Escape");
  await expect(fillPicker).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({
    fill: initialFill.fill,
  });

  await bar.getByRole("button", { name: "채움 색 선택", exact: true }).click();
  await fillPicker.getByRole("button", { name: "약한 파랑 #3B6DC0", exact: true }).click();
  await fillPicker.getByRole("slider", { name: "채움 색 불투명도", exact: true }).fill("40");
  await fillPicker.getByRole("button", { name: "색상 선택 닫기", exact: true }).click();
  await expect(fillPicker).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({
    fill: { color: "$pal-blue-soft", opacity: 0.4, on: true },
  });
});

test("드로잉 세부 설정 색상 선택기는 취소·선택 없이 즉시 적용되고 Enter로 확정, Esc로 복구된다", async ({ page, scenario }) => {
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("H");
  const spot = await chartPoint(page, 0.5, 0.5);
  await page.mouse.click(spot.x, spot.y);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  await page.getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const details = page.getByRole("dialog", { name: "수평선 세부 설정", exact: true });
  await details.getByRole("button", { name: "선 색 선택", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "선 색", exact: true });

  await expect(picker.getByRole("button", { name: "취소", exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "선택", exact: true })).toHaveCount(0);
  await picker.getByRole("button", { name: "빨강 #EE6D76", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(picker).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "$pal-red-base" } });

  await picker.getByRole("tab", { name: "사용자 지정", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(picker.getByRole("textbox", { name: "HEX", exact: true })).toBeVisible();
  await picker.getByRole("textbox", { name: "HEX", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(details).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "$pal-red-base" } });

  await details.getByRole("button", { name: "선 색 선택", exact: true }).click();
  await picker.getByRole("tab", { name: "사용자 지정", exact: true }).click();
  await picker.getByRole("textbox", { name: "HEX", exact: true }).fill("#336699");
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "#336699" } });

  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(details).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "$pal-red-base" } });
});

test("차트·지표 ColorTable 직접 고르기 팝오버도 즉시 적용되고 바깥 클릭·닫기·Enter로 확정, Esc로 원래 색을 복구한다", async ({ page, scenario }) => {
  seedRsi(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await page.locator('[data-chart-panel-toggle="cell-0"]').click();
  await expect(rightPanel(page)).toBeVisible();
  await rightPanel(page).getByRole("tab", { name: /^지표/ }).click();
  await configButton(page, "RSI").click();

  const detail = detailRegion(page, "RSI 14 설정");
  const more = detail.getByRole("button", { name: "색 더 보기", exact: true });
  if (await more.isVisible()) await more.click();

  const readColors = () => {
    const win = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "chart");
    return win?.kind === "chart" ? parseChartSettings(win.chartSettings).indicators[0]?.style.colors : [];
  };

  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "선 색", exact: true });
  await expect(picker.getByRole("button", { name: "취소", exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "선택", exact: true })).toHaveCount(0);

  await picker.getByRole("textbox", { name: "HEX", exact: true }).fill("#224466");

  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(detail).toBeVisible();
  await saveLayout(page);
  await pollSaved(readColors).toEqual(["ind-1"]);

  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  await picker.getByRole("textbox", { name: "HEX", exact: true }).fill("#336699");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await saveLayout(page);
  await pollSaved(readColors).toEqual(["#336699"]);

  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  await expect(picker.getByLabel("최근 쓴 색상", { exact: true }).getByRole("button", { name: "최근 색상 #336699", exact: true })).toBeVisible();
  await picker.getByRole("tab", { name: "기본 색상", exact: true }).click();
  await picker.getByRole("button", { name: "청록 #00A993", exact: true }).click();
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "색상 선택 닫기", exact: true }).click();
  await expect(picker).toBeHidden();
  await saveLayout(page);
  await pollSaved(readColors).toEqual(["pal-teal-base"]);
});

declare global {
  interface Window {
    strokeColorProbe?: { colors(): string[]; reset(): void };
  }
}

test("공용 테마 색상표로 저장한 지표와 드로잉은 다크·화이트 테마 전환 시 새 테마 팔레트 색으로 다시 그려진다", async ({ page, scenario }) => {
  seedRsi(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(installFrameProbe);
  await page.addInitScript(() => {
    const seen = new Set<string>();
    const origStroke: (this: CanvasRenderingContext2D, path?: Path2D) => void = CanvasRenderingContext2D.prototype.stroke;
    CanvasRenderingContext2D.prototype.stroke = function strokeWithProbe(this: CanvasRenderingContext2D, path?: Path2D) {
      if (typeof this.strokeStyle === "string") seen.add(this.strokeStyle.toUpperCase());
      if (path !== undefined) origStroke.call(this, path);
      else origStroke.call(this);
    };
    window.strokeColorProbe = {
      colors: () => [...seen],
      reset: () => seen.clear(),
    };
  });
  await page.goto("/chart");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await page.locator('[data-chart-panel-toggle="cell-0"]').click();
  await expect(rightPanel(page)).toBeVisible();
  await rightPanel(page).getByRole("tab", { name: /^지표/ }).click();
  await configButton(page, "RSI").click();
  const detail = detailRegion(page, "RSI 14 설정");
  await detail.getByRole("group", { name: "색상표", exact: true }).getByRole("button", { name: "빨강 #EE6D76", exact: true }).click();

  const readIndicatorColors = () => {
    const win = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "chart");
    return win?.kind === "chart" ? parseChartSettings(win.chartSettings).indicators[0]?.style.colors : [];
  };
  await saveLayout(page);
  await pollSaved(readIndicatorColors).toEqual(["pal-red-base"]);
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();

  await cell(page).focus();
  await page.keyboard.press("H");
  const spot = await chartPoint(page, 0.5, 0.45);
  await page.mouse.click(spot.x, spot.y);
  await pollSaved(() => scenario.documents.drawings("005930").length).toBe(1);

  const bar = page.getByRole("toolbar", { name: "드로잉 스타일", exact: true });
  await bar.getByRole("button", { name: "선 색 선택", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "선 색", exact: true });
  await picker.getByRole("button", { name: "청록 #00A993", exact: true }).click();
  await picker.getByRole("button", { name: "색상 선택 닫기", exact: true }).click();
  await pollSaved(() => scenario.documents.drawings("005930")[0]?.style).toMatchObject({ line: { color: "$pal-teal-base" } });

  const indicatorLineColor = () =>
    page.evaluate(() => {
      const custom = window.frameProbe.snapshot().filter((s) => s.type === "Custom" && s.data.length > 0);
      return custom[0]?.style.color?.toUpperCase() ?? null;
    });
  const drawingSwatchBg = () =>
    bar.getByRole("button", { name: "선 색 선택", exact: true }).locator("i").evaluate((el) => {
      const inner = el.querySelector("span") ?? el;
      return getComputedStyle(inner).backgroundColor;
    });

  await expect.poll(indicatorLineColor).toBe(PALETTE_HEX.dark["pal-red-base"]);
  await expect.poll(drawingSwatchBg).toBe("rgb(0, 169, 147)");
  await expect.poll(() => page.evaluate(() => window.strokeColorProbe?.colors() ?? [])).toContain(PALETTE_HEX.dark["pal-teal-base"]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await mkdir(resolve("../target/ux-screens"), { recursive: true });
    await page.screenshot({ path: resolve("../target/ux-screens/theme-palette-dark.png") });
  }

  await page.evaluate(() => window.strokeColorProbe?.reset());
  await openSystemSettings(page);
  const sysDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await sysDialog.getByRole("tab", { name: /^화면/ }).click();
  await sysDialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "화이트", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Escape");

  await expect.poll(indicatorLineColor).toBe(PALETTE_HEX.light["pal-red-base"]);
  await expect.poll(drawingSwatchBg).toBe("rgb(0, 112, 97)");
  await expect.poll(() => page.evaluate(() => window.strokeColorProbe?.colors() ?? [])).toContain(PALETTE_HEX.light["pal-teal-base"]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await page.screenshot({ path: resolve("../target/ux-screens/theme-palette-light.png") });
  }
  expect(readIndicatorColors()).toEqual(["pal-red-base"]);
  expect(scenario.documents.drawings("005930")[0]?.style).toMatchObject({ line: { color: "$pal-teal-base" } });

  await page.evaluate(() => window.strokeColorProbe?.reset());
  await openSystemSettings(page);
  await sysDialog.getByRole("tab", { name: /^화면/ }).click();
  await sysDialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "다크", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("Escape");

  await expect.poll(indicatorLineColor).toBe(PALETTE_HEX.dark["pal-red-base"]);
  await expect.poll(drawingSwatchBg).toBe("rgb(0, 169, 147)");
  await expect.poll(() => page.evaluate(() => window.strokeColorProbe?.colors() ?? [])).toContain(PALETTE_HEX.dark["pal-teal-base"]);
});
