import { expect, test } from "vitest";
import { DEFAULT_DRAWING_PREFS, DEFAULT_PINNED_TOOLS, DRAWING_PREFS_VERSION, parseDrawingPrefs } from "./prefs";

const saved = { magnet: false, magnetStrength: "strong", keepDrawing: true, pinnedTools: ["trendline"], newScope: "cell" };

test("새 설정은 막대와 즐겨찾기 퀵 바를 숨긴 상태로 시작하고 버전을 2로 둔다", () => {
  expect(DEFAULT_DRAWING_PREFS.version).toBe(DRAWING_PREFS_VERSION);
  expect(DEFAULT_DRAWING_PREFS.toolbarHidden).toBe(true);
  expect(DEFAULT_DRAWING_PREFS.favoritesBar).toBe(false);
  const prefs = parseDrawingPrefs({});
  expect(prefs.version).toBe(DRAWING_PREFS_VERSION);
  expect(prefs.toolbarHidden).toBe(true);
  expect(prefs.favoritesBar).toBe(false);
});

test("version이 없는 옛 저장값은 다른 드로잉 설정을 유지하면서 한 번만 숨김 기본값으로 전환한다", () => {
  const prefs = parseDrawingPrefs({ ...saved, toolbarHidden: false, favoritesBar: true });
  expect(prefs.version).toBe(DRAWING_PREFS_VERSION);
  expect(prefs.toolbarHidden).toBe(true);
  expect(prefs.favoritesBar).toBe(false);
  expect(prefs).toMatchObject(saved);
  expect(parseDrawingPrefs({ ...saved, version: Number.NaN, toolbarHidden: false }).toolbarHidden).toBe(true);
});

test("pinnedTools가 비어 있는 새 설정은 기본 추천 즐겨찾기를 쓰고 명시적으로 빈 배열을 저장하면 유지한다", () => {
  expect(parseDrawingPrefs({}).pinnedTools).toEqual([...DEFAULT_PINNED_TOOLS]);
  expect(parseDrawingPrefs({ pinnedTools: [] }).pinnedTools).toEqual([]);
});

test("버전 2 저장값은 toolbarHidden과 favoritesBar를 그대로 읽고 불리언이 아니면 숨김으로 읽는다", () => {
  const shown = parseDrawingPrefs({ ...saved, version: DRAWING_PREFS_VERSION, toolbarHidden: false, favoritesBar: true });
  expect(shown.toolbarHidden).toBe(false);
  expect(shown.favoritesBar).toBe(true);
  expect(parseDrawingPrefs({ ...saved, version: DRAWING_PREFS_VERSION, toolbarHidden: "yes" }).toolbarHidden).toBe(true);
  expect(parseDrawingPrefs({ ...saved, version: DRAWING_PREFS_VERSION, favoritesBar: "yes" }).favoritesBar).toBe(false);
});

test.each([
  ["옛 비율 자리", { x: 0.8, y: 0.8 }],
  ["모양이 틀린 값", "left"],
  ["null", null],
])("옛 설정의 dockAt(%s)은 읽기를 실패시키지 않고 결과에서 빠진다", (_, dockAt) => {
  const prefs = parseDrawingPrefs({ ...saved, dockAt });
  expect(prefs).toMatchObject(saved);
  expect(prefs).not.toHaveProperty("dockAt");
});
