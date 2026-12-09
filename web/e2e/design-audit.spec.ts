import { expect, test } from "./harness";
import { UI_CEILINGS, measureUi, type UiMetrics } from "./ui-audit";
import { CLOCK, openTradingWorkspace } from "./ui-audit-data";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

const LABELS: Record<keyof UiMetrics, string> = {
  borderSides: "보이는 테두리 변 수",
  controlHeights: "조작부 높이 가짓수",
  directionTextPercent: "등락색 글자 비율(%)",
  semiboldTextPercent: "600 이상 굵기 글자 비율(%)",
};

test("기본 작업 화면의 산만함 수치가 상한을 넘지 않는다", async ({ page, scenario }) => {
  await openTradingWorkspace(page, scenario);
  const metrics = await measureUi(page);
  test.info().annotations.push({ type: "ui-audit", description: JSON.stringify(metrics) });
  console.log(`ui-audit: ${JSON.stringify(metrics)}`);
  for (const key of Object.keys(LABELS) as (keyof UiMetrics)[]) {
    expect.soft(metrics[key], LABELS[key]).toBeLessThanOrEqual(UI_CEILINGS[key]);
  }
});
