import { expect, test } from "vitest";
import { DEFAULT_DRAWING_PREFS, DEFAULT_PINNED_TOOLS, DRAWING_PREFS_VERSION, parseDrawingPrefs } from "./prefs";

const saved = { magnet: false, magnetStrength: "strong", keepDrawing: true, pinnedTools: ["trendline"], newScope: "cell" };

test("새 설정은 즐겨찾기 퀵 바를 숨긴 상태로 시작하고 버전을 3으로 두며 toolbarHidden을 갖지 않는다", () => {
  expect(DEFAULT_DRAWING_PREFS.version).toBe(DRAWING_PREFS_VERSION);
  expect(DEFAULT_DRAWING_PREFS.version).toBe(3);
  expect(DEFAULT_DRAWING_PREFS.favoritesBar).toBe(false);
  expect(DEFAULT_DRAWING_PREFS).not.toHaveProperty("toolbarHidden");
  const prefs = parseDrawingPrefs({});
  expect(prefs.version).toBe(DRAWING_PREFS_VERSION);
  expect(prefs.favoritesBar).toBe(false);
  expect(prefs).not.toHaveProperty("toolbarHidden");
});

test.each([
  ["버전 없음", undefined, true],
  ["버전 없음", undefined, false],
  ["버전 1", 1, true],
  ["버전 1", 1, false],
  ["NaN", Number.NaN, true],
  ["NaN", Number.NaN, false],
])("옛 저장값(%s, toolbarHidden=%s)은 다른 드로잉 설정을 유지하면서 favoritesBar를 끄고 toolbarHidden을 버린다", (_, version, toolbarHidden) => {
  const raw = version === undefined
    ? { ...saved, toolbarHidden, favoritesBar: true }
    : { ...saved, version, toolbarHidden, favoritesBar: true };
  const prefs = parseDrawingPrefs(raw);
  expect(prefs.version).toBe(DRAWING_PREFS_VERSION);
  expect(prefs.favoritesBar).toBe(false);
  expect(prefs).not.toHaveProperty("toolbarHidden");
  expect(prefs).toMatchObject(saved);
});

test("pinnedTools가 비어 있는 새 설정은 기본 추천 즐겨찾기를 쓰고 명시적으로 빈 배열을 저장하면 유지한다", () => {
  expect(parseDrawingPrefs({}).pinnedTools).toEqual([...DEFAULT_PINNED_TOOLS]);
  expect(parseDrawingPrefs({ pinnedTools: [] }).pinnedTools).toEqual([]);
});

test("버전 2 저장값은 favoritesBar를 유지하고 toolbarHidden을 버리며 불리언이 아니면 끈다", () => {
  const migrated = parseDrawingPrefs({ ...saved, version: 2, toolbarHidden: true, favoritesBar: true });
  expect(migrated.version).toBe(DRAWING_PREFS_VERSION);
  expect(migrated.favoritesBar).toBe(true);
  expect(migrated).not.toHaveProperty("toolbarHidden");
  expect(migrated).toMatchObject(saved);
  expect(parseDrawingPrefs({ ...saved, version: 2, favoritesBar: "yes" }).favoritesBar).toBe(false);
  const current = parseDrawingPrefs({ ...saved, version: DRAWING_PREFS_VERSION, toolbarHidden: true, favoritesBar: "yes" });
  expect(current.favoritesBar).toBe(false);
  expect(current).not.toHaveProperty("toolbarHidden");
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
