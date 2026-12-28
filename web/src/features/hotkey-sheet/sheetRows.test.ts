import { expect, test } from "vitest";
import { EVERY_MODE, gestureHelp } from "../../chart/drawings/gestures";
import { registeredModes } from "../../chart/drawings/modes";
import { actualKeys, DEFAULT_KEYS, HOTKEY_ACTIONS } from "../../lib/hotkeys";
import { keyParts, kindCounts, SHEET_KINDS, sheetSections } from "./sheetRows";

const rows = (query = "", keys = DEFAULT_KEYS) => sheetSections(keys, query).flatMap((section) => section.rows);

test("묶음 아홉 개가 정해진 순서로 나오고 모든 동작이 한 번씩 들어 있다", () => {
  expect(sheetSections(DEFAULT_KEYS, "").map((section) => section.label)).toEqual(["어디서나", "차트", "그리기", "창과 레이아웃", "목록", "주문", "복기", "조건검색과 백테스트", "유사 패턴"]);
  const ids = rows().map((row) => row.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toEqual(expect.arrayContaining(HOTKEY_ACTIONS.map((action) => action.id)));
});

test("종류로 거르면 그 종류만 남고 종류마다의 개수를 더하면 모두다", () => {
  const counts = kindCounts(sheetSections(DEFAULT_KEYS, ""));
  for (const kind of SHEET_KINDS) {
    const shown = sheetSections(DEFAULT_KEYS, "", kind).flatMap((section) => section.rows);
    expect(shown).toHaveLength(counts[kind]);
    expect(shown.every((row) => row.kind === kind)).toBe(true);
    expect(counts[kind]).toBeGreaterThan(0);
  }
  expect(SHEET_KINDS.reduce((sum, kind) => sum + counts[kind], 0)).toBe(rows().length);
});

test("키 없는 도구는 찾기로 실행하는 줄이고 키를 넣으면 단축키 줄이 된다", () => {
  const ray = (keys = DEFAULT_KEYS) => rows("", keys).find((row) => row.id === "tool:ray");
  expect(ray()).toMatchObject({ kind: "find", labels: [] });
  expect(ray(actualKeys({ "tool:ray": ["Alt+KeyQ"] }))).toMatchObject({ kind: "key", labels: ["Alt+Q"] });
});

test("바꾼 키가 줄에 나타나고 키 이름으로도 찾는다", () => {
  const keys = actualKeys({ search: ["Alt+KeyQ"] });
  expect(rows("", keys).find((row) => row.id === "search")?.labels).toEqual(["Alt+Q"]);
  expect(rows("alt+q", keys).map((row) => row.id)).toEqual(["search"]);
});

test("드로잉 조작을 모두 담고 동작·조작·보조키로 찾는다", () => {
  expect(EVERY_MODE).toEqual(registeredModes());
  const names = rows().map((row) => row.name);
  expect(names).toEqual(expect.arrayContaining(gestureHelp(EVERY_MODE).map((row) => row.label)));
  expect(rows("시연").map((row) => row.name)).toEqual(["시연 커서"]);
  expect(rows("Ctrl+드로잉 끌기").map((row) => row.name)).toEqual(["복제"]);
});

test("키 이름은 +로 나누되 키 자체가 +인 것은 나누지 않는다", () => {
  expect(keyParts("Ctrl+Shift+Z")).toEqual(["Ctrl", "Shift", "Z"]);
  expect(keyParts("Ctrl+Num +")).toEqual(["Ctrl", "Num +"]);
  expect(keyParts("?")).toEqual(["?"]);
});
