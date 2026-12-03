import { parseChartSettings } from "../src/chart/settings";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { chartPoint, drawings, open } from "./drawing-probe";
import { configButton, detailRegion, rightPanel } from "./indicator-ui";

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
  await linePicker.getByRole("button", { name: "빨강 #FF6B78", exact: true }).click();
  await expect(linePicker).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ border: { color: "#FF6B78" } });

  await page.mouse.click(10, 10);
  await expect(linePicker).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ border: { color: "#FF6B78" } });

  await bar.getByRole("button", { name: "채움 색 선택", exact: true }).click();
  const fillPicker = page.getByRole("dialog", { name: "채움 색", exact: true });
  await fillPicker.getByRole("button", { name: "청록 #5FCDB8", exact: true }).click();
  await fillPicker.getByRole("slider", { name: "채움 색 불투명도", exact: true }).fill("50");
  await fillPicker.getByRole("switch", { name: "채움 켜기", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({
    fill: { color: "#5FCDB8", opacity: 0.5, on: false },
  });

  await page.keyboard.press("Escape");
  await expect(fillPicker).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({
    fill: initialFill.fill,
  });

  await bar.getByRole("button", { name: "채움 색 선택", exact: true }).click();
  await fillPicker.getByRole("button", { name: "진한 파랑 #4A7FE0", exact: true }).click();
  await fillPicker.getByRole("slider", { name: "채움 색 불투명도", exact: true }).fill("40");
  await fillPicker.getByRole("button", { name: "색상 선택 닫기", exact: true }).click();
  await expect(fillPicker).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({
    fill: { color: "#4A7FE0", opacity: 0.4, on: true },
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
  await picker.getByRole("button", { name: "빨강 #FF6B78", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(picker).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "#FF6B78" } });

  await picker.getByRole("tab", { name: "사용자 지정", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(picker.getByRole("textbox", { name: "HEX", exact: true })).toBeVisible();
  await picker.getByRole("textbox", { name: "HEX", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(details).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "#FF6B78" } });

  await details.getByRole("button", { name: "선 색 선택", exact: true }).click();
  await picker.getByRole("tab", { name: "사용자 지정", exact: true }).click();
  await picker.getByRole("textbox", { name: "HEX", exact: true }).fill("#336699");
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "#336699" } });

  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(details).toBeVisible();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { color: "#FF6B78" } });
});

test("차트·지표 ColorTable 직접 고르기 팝오버도 즉시 적용되고 바깥 클릭·닫기·Enter로 확정, Esc로 원래 색을 복구한다", async ({ page, scenario }) => {
  seedRsi(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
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
  await pollSaved(readColors).toEqual(["#224466"]);

  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(detail).toBeVisible();
  await pollSaved(readColors).toEqual(["ind-1"]);

  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  await picker.getByRole("textbox", { name: "HEX", exact: true }).fill("#336699");
  await pollSaved(readColors).toEqual(["#336699"]);
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await pollSaved(readColors).toEqual(["#336699"]);

  await detail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  await expect(picker.getByLabel("최근 쓴 색상", { exact: true }).getByRole("button", { name: "최근 색상 #336699", exact: true })).toBeVisible();
  await picker.getByRole("tab", { name: "기본 색상", exact: true }).click();
  await picker.getByRole("button", { name: "청록 #5FCDB8", exact: true }).click();
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "색상 선택 닫기", exact: true }).click();
  await expect(picker).toBeHidden();
  await pollSaved(readColors).toEqual(["#5FCDB8"]);
});
