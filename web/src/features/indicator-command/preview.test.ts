import { expect, test } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { previewSettings } from "./preview";

test("지표 미리보기는 원본 설정과 표시 여부를 보존한다", () => {
  const saved = structuredClone(SAVED_CHART_BASE_SETTINGS);
  const current = saved.indicators[0]!;
  const shown = previewSettings(saved, { id: current.id, panelId: "unused", spec: { kind: "volume", maPeriod: 60 }, style: { colors: ["ind-3"], width: 3 }, placement: "panel" });
  expect(shown.indicators).toHaveLength(saved.indicators.length);
  expect(shown.indicators[0]).toMatchObject({ spec: { kind: "volume", maPeriod: 60 }, visible: current.visible });
  expect(saved).toEqual(SAVED_CHART_BASE_SETTINGS);
  expect(previewSettings(saved, null)).toBe(saved);
});

test("거래량 미리보기는 고른 자리와 불투명도로 그린다", () => {
  const saved = structuredClone(SAVED_CHART_BASE_SETTINGS);
  const style = { colors: ["ind-2" as const], width: 1 as const, barOpacity: 0.7 };
  const current = saved.indicators[0]!;
  const moved = previewSettings(saved, { id: current.id, panelId: "preview-pane", spec: current.spec, style, placement: "price" });
  expect(moved.indicators[0]).toMatchObject({ id: current.id, panel: "price", style });
  expect(moved.panels).toEqual([]);
  expect(saved).toEqual(SAVED_CHART_BASE_SETTINGS);
});
