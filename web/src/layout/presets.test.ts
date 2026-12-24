import { expect, test } from "vitest";
import { toWireWindow } from "../persist/windowStates";
import { readDraftWindows } from "../persist/restore";
import { WINDOW_KINDS, type WindowKind } from "./kinds";
import { parsePlacement } from "./placement";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, type PeriodSettingsMap } from "../chart/settings";
import { DEFAULT_LAYOUT } from "../stores/layout";
import { withDefaultChartSettings } from "./chartDefaults";
import { minWindowSize, toPx, workArea } from "./canvas/geometry";
import { LAYOUT_PRESETS, layoutFromPreset, presetById, visitorLayout } from "./presets";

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

const visitorBoxes = (width: number, height: number) => {
  const layout = visitorLayout("combined", { w: width, h: height });
  return new Map(layout.windows.map((window) => [window.id as string, { kind: window.kind, ...toPx(layout.placement.canvas!.rects[window.id]!, workArea(width, height)!) }]));
};

test("넓은 화면의 방문자 처음 배치는 가로 59:20:21, 세로 45:55다", () => {
  const boxes = visitorBoxes(2444, 1348);
  const columnShare = (from: number, to: number) => Math.round(((to - from) / 2444) * 100);
  const book = boxes.get("book")!;
  const ranking = boxes.get("ranking")!;

  expect([columnShare(0, book.x), columnShare(book.x, ranking.x), columnShare(ranking.x, 2444)]).toEqual([59, 20, 21]);
  for (const upper of ["cell-0", "book"]) expect(Math.round((boxes.get(upper)!.h / 1348) * 100)).toBe(45);
  expect(Math.round((boxes.get("cell-1")!.h / 1348) * 100)).toBe(54);
});

test.each([[1324, 808], [1804, 988], [2444, 1348]])("작업 영역 %i×%i에서 방문자 창은 최소 크기를 지키고 겹치지 않는다", (width, height) => {
  const boxes = [...visitorBoxes(width, height).values()];

  for (const box of boxes) {
    expect(box.w).toBeGreaterThanOrEqual(minWindowSize(box.kind).w - 0.5);
    expect(box.h).toBeGreaterThanOrEqual(minWindowSize(box.kind).h - 0.5);
    expect(box.x + box.w).toBeLessThanOrEqual(width + 0.5);
    expect(box.y + box.h).toBeLessThanOrEqual(height + 0.5);
    for (const other of boxes) {
      if (other === box) continue;
      const apart = box.x + box.w <= other.x + 0.5 || other.x + other.w <= box.x + 0.5 || box.y + box.h <= other.y + 0.5 || other.y + other.h <= box.y + 0.5;
      expect(apart).toBe(true);
    }
  }
});
