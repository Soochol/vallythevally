import { expect, test } from "vitest";
import { toWireWindow } from "../persist/windowStates";
import { readDraftWindows } from "../persist/restore";
import { WINDOW_KINDS, type WindowKind } from "./kinds";
import { parsePlacement, type Rect } from "./placement";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, type PeriodSettingsMap } from "../chart/settings";
import { minWindowSize, toPx, WINDOW_GAP, workArea } from "./canvas/geometry";
import { LAYOUT_PRESETS, layoutFromPreset, memberLayout, presetById, visitorLayout } from "./presets";

const SCREEN = { w: 1804, h: 1004 };

test("모든 레이아웃 틀이 유효한 창 목록과 배치를 갖는다", () => {
  expect(LAYOUT_PRESETS.map((preset) => preset.id)).toEqual(["default"]);
  for (const preset of LAYOUT_PRESETS) {
    const chartCount = preset.windows.filter((window) => window.kind === "chart").length;
    expect(chartCount).toBeGreaterThanOrEqual(1);

    const ids = preset.windows.map((window) => window.id);
    expect(new Set(ids).size).toBe(ids.length);

    const counts = new Map<WindowKind, number>();
    for (const window of preset.windows) counts.set(window.kind, (counts.get(window.kind) ?? 0) + 1);
    for (const [kind, count] of counts) {
      expect(count).toBeLessThanOrEqual(WINDOW_KINDS[kind].maxCount);
    }

    const wireWindows = layoutFromPreset(preset, "id", preset.name, {}, SCREEN).windows.map(toWireWindow);
    expect(readDraftWindows(wireWindows)).not.toBeNull();

    const parsed = parsePlacement(preset.placementFor(SCREEN));
    expect(parsed.dock).not.toBeNull();
    expect(parsed.canvas).not.toBeNull();
    expect([...(parsed.canvas?.order ?? [])].sort()).toEqual([...ids].sort());
  }
});

test("첫 화면과 기본 틀로 만든 레이아웃은 창과 배치가 같다", () => {
  const presetWindows = LAYOUT_PRESETS.flatMap((preset) => preset.windows);
  expect(presetWindows.filter((window) => "chartSettings" in window)).toEqual([]);
  const first = memberLayout(SCREEN, {});
  const created = layoutFromPreset(presetById("default"), "id", "기본", {}, SCREEN);
  expect([created.windows, created.placement, created.sync]).toEqual([first.windows, first.placement, first.sync]);
});

test("layoutFromPreset은 틀과 독립된 사본을 만든다", () => {
  const basic = presetById("default");
  const copy = layoutFromPreset(basic, "custom-id", "기본", {}, SCREEN);
  expect(copy.id).toBe("custom-id");
  expect(copy.name).toBe("기본");
  expect(copy.windows).not.toBe(basic.windows);
  expect(copy.placement).toEqual(basic.placementFor(SCREEN));
});

test("프리셋의 차트는 사용자 기본값, 없으면 주기별 코드 기본값으로 만든다", () => {
  const chartSettingsOf = (templates: PeriodSettingsMap) =>
    layoutFromPreset(presetById("default"), "id", "기본", templates, SCREEN).windows.flatMap((w) => (w.kind === "chart" ? [w.chartSettings] : []));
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

const memberBoxes = (width: number, height: number) => {
  const layout = memberLayout({ w: width, h: height }, {});
  return new Map<WindowKind, Rect>(layout.windows.map((window) => [window.kind, toPx(layout.placement.canvas!.rects[window.id]!, workArea(width, height)!)]));
};

const expectMinimumsWithoutOverlap = (boxes: ReadonlyMap<WindowKind, Rect>) => {
  const all = [...boxes];
  for (const [kind, box] of all) {
    expect(box.w).toBeGreaterThanOrEqual(minWindowSize(kind).w - 0.5);
    expect(box.h).toBeGreaterThanOrEqual(minWindowSize(kind).h - 0.5);
    for (const [other, next] of all) {
      if (other === kind) continue;
      const apart = box.x + box.w <= next.x + 0.5 || next.x + next.w <= box.x + 0.5 || box.y + box.h <= next.y + 0.5 || next.y + next.h <= box.y + 0.5;
      expect(apart, `${kind}·${other}`).toBe(true);
    }
  }
};

test.each([[1804, 868], [1804, 988], [2444, 1348]])("작업 영역 %i×%i에서 가입자 처음 배치는 차트, 호가주문과 그 아래 체결 둘, 관심종목의 세 열이다", (width, height) => {
  const boxes = memberBoxes(width, height);
  const box = (kind: WindowKind) => boxes.get(kind)!;

  expect([...boxes.keys()]).toEqual(["chart", "order", "trades", "program", "watchlist"]);
  expectMinimumsWithoutOverlap(boxes);
  for (const column of [box("chart"), box("watchlist")]) expect([column.y, column.h]).toEqual([0, height]);
  expect(box("chart").x).toBe(0);
  expect(box("watchlist").x + box("watchlist").w).toBeCloseTo(width);
  expect(box("order").h).toBeCloseTo(minWindowSize("order").h);
  expect(box("trades").x).toBeCloseTo(box("order").x);
  expect(box("program").x + box("program").w).toBeCloseTo(box("order").x + box("order").w);
  for (const tape of [box("trades"), box("program")]) {
    expect(tape.y).toBeCloseTo(box("order").h + WINDOW_GAP);
    expect(tape.y + tape.h).toBeCloseTo(height);
  }
});

test.each([[1164, 628], [1324, 808]])("호가주문 아래에 체결이 들어갈 높이가 없는 작업 영역 %i×%i에서는 체결 둘을 호가주문 옆에 쌓는다", (width, height) => {
  const boxes = memberBoxes(width, height);
  const box = (kind: WindowKind) => boxes.get(kind)!;

  expectMinimumsWithoutOverlap(boxes);
  expect(box("order").h).toBe(height);
  expect(box("trades").x).toBeCloseTo(box("order").x + box("order").w + WINDOW_GAP);
  expect(box("program").x).toBeCloseTo(box("trades").x);
  expect(box("program").y).toBeCloseTo(box("trades").h + WINDOW_GAP);
});

test("휴대폰에서 처음 로그인해도 PC에서 쓸 수 있는 배치를 만든다", () => {
  expect(memberLayout({ w: 274, h: 752 }, {}).placement.canvas!.rects).toEqual(memberLayout({ w: 1164, h: 752 }, {}).placement.canvas!.rects);
});
