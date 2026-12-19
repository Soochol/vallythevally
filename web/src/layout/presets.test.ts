import { expect, test } from "vitest";
import { toWireWindow } from "../persist/windowStates";
import { readDraftWindows } from "../persist/restore";
import { WINDOW_KINDS, type WindowKind } from "./kinds";
import { parsePlacement } from "./placement";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, type PeriodSettingsMap } from "../chart/settings";
import { DEFAULT_LAYOUT } from "../stores/layout";
import { withDefaultChartSettings } from "./chartDefaults";
import { LAYOUT_PRESETS, layoutFromPreset, presetById } from "./presets";

test("모든 레이아웃 틀이 유효한 창 목록과 배치를 갖는다", () => {
  expect(LAYOUT_PRESETS.map((preset) => preset.id)).toEqual(["default"]);
  for (const preset of LAYOUT_PRESETS) {
    const chartCount = preset.windows.filter((window) => window.kind === "chart").length;
    expect(chartCount).toBeGreaterThanOrEqual(1);
    expect(preset.windows.some((window) => window.kind === "order")).toBe(false);

    const ids = preset.windows.map((window) => window.id);
    expect(new Set(ids).size).toBe(ids.length);

    const counts = new Map<WindowKind, number>();
    for (const window of preset.windows) counts.set(window.kind, (counts.get(window.kind) ?? 0) + 1);
    for (const [kind, count] of counts) {
      expect(count).toBeLessThanOrEqual(WINDOW_KINDS[kind].maxCount);
    }

    const wireWindows = layoutFromPreset(preset, "id", preset.name, {}).windows.map(toWireWindow);
    expect(readDraftWindows(wireWindows)).not.toBeNull();

    const parsed = parsePlacement(preset.placement);
    expect(parsed.dock).not.toBeNull();
    expect(parsed.canvas).not.toBeNull();
    expect([...(parsed.canvas?.order ?? [])].sort()).toEqual([...ids].sort());
  }
});

test("틀과 첫 실행 레이아웃은 차트 설정을 한 곳에서 만든다", () => {
  const presetWindows = LAYOUT_PRESETS.flatMap((preset) => preset.windows);
  expect(presetWindows.filter((window) => "chartSettings" in window)).toEqual([]);
  expect(DEFAULT_LAYOUT.windows).toEqual(withDefaultChartSettings(presetById("default").windows, {}));
});

test("layoutFromPreset은 틀과 독립된 사본을 만든다", () => {
  const basic = presetById("default");
  const copy = layoutFromPreset(basic, "custom-id", "기본", {});
  expect(copy.id).toBe("custom-id");
  expect(copy.name).toBe("기본");
  expect(copy.windows).not.toBe(basic.windows);
  expect(copy.placement).not.toBe(basic.placement);
});

test("프리셋의 차트는 사용자 기본값, 없으면 주기별 코드 기본값으로 만든다", () => {
  const chartSettingsOf = (templates: PeriodSettingsMap) =>
    layoutFromPreset(presetById("default"), "id", "기본", templates).windows.flatMap((w) => (w.kind === "chart" ? [w.chartSettings] : []));
  const daily = { ...CODE_DEFAULT_PERIOD_SETTINGS.D, style: "line" as const };
  expect(chartSettingsOf({})).toEqual([defaultChartSettings("D")]);
  expect(chartSettingsOf({ D: daily })).toEqual([{ ...daily, v: 2, compare: [], showOhlcChange: false }]);
});
