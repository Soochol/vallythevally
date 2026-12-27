import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { installChartProbe } from "./chart-probe";
import { choose, painted } from "./custom-indicator-colors";
import { cell, DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";
import { openGearDetail } from "./indicator-ui";

const SOURCE = `fast = sma(close, 5)
slow = sma(close, 20)
fill(fast, slow, "추세")
mark(cross_up(fast, slow), "골든", at="below")
mark(cross_down(fast, slow), "데드", at="above")
plot(fast, "5일", color=fast > slow)
plot(slow, "20일")`;

const SIGNALS: CustomIndicator = { id: "signals", name: "신호 채움", source: SOURCE, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };

function openWith(scenario: Scenario): void {
  scenario.reply("/api/setup/custom-indicators", { body: [SIGNALS] });
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => ({ body: { ...request.postDataJSON(), updatedAt: 1 } }));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2, style: "candle", scale: "normal", compare: [], panels: [],
    indicators: [{ id: "c1", spec: { kind: "custom", indicatorId: SIGNALS.id, params: {} }, panel: "price", visible: true, style: { colors: [], width: 2, plots: {} } }],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: [{ id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings }],
  });
}

test("코드로 그린 표시·채움·조건 색은 설정에서 고른 색으로 다시 그려지고 숨기면 사라진다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  openWith(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page).locator('[data-indicator-row="c1"]')).toContainText(/20일 [\d,]+/);

  const detail = await openGearDetail(page, "신호 채움");
  const mark = await choose(detail, "표시 골든", "한 가지 색 고르기", "골든 색", /^보라 #/);
  await expect.poll(() => painted(page, mark, 1)).toBeGreaterThan(20);

  const fill = await choose(detail, "채움 추세", "한 가지 색 고르기", "추세 색", /^청록 #/);
  await expect.poll(() => painted(page, fill, 0.18)).toBeGreaterThan(200);

  const line = await choose(detail, "5일", "참일 때 색 고르기", "5일 색", /^분홍 #/);
  await expect.poll(() => painted(page, line, 1)).toBeGreaterThan(10);

  await detail.getByRole("group", { name: "골든 보기" }).getByRole("button", { name: "숨김" }).click();
  await expect.poll(() => painted(page, mark, 1)).toBe(0);
  await detail.getByRole("group", { name: "추세 보기" }).getByRole("button", { name: "숨김" }).click();
  await expect.poll(() => painted(page, fill, 0.18)).toBeLessThan(20);
});
