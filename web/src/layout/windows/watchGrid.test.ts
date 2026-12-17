import { describe, expect, test } from "vitest";
import {
  assignCellSlot,
  cellOfList,
  clearListFromGrid,
  DEFAULT_WATCH_GRID,
  hiddenSlotCount,
  isWatchGrid,
  normalizeWatchGrid,
  placeWatchGroups,
  resizeWatchGridSlots,
  resolveCellSlots,
  sameWatchGrid,
  visibleCellSlots,
  type WatchGrid,
} from "./watchGrid";

const grid = (cols: number, rows: number, ...cells: string[][]): WatchGrid => ({ cols, rows, cells });
const shown = (g: WatchGrid, ids: string): string => placeWatchGroups(g, [...ids]).map((cell) => cell.join("")).join("|");

describe("placeWatchGroups", () => {
  test("놓인 적 없는 목록은 그룹을 보이는 칸에 차례로 고르게 나눈다", () => {
    expect(shown(grid(1, 1), "abc")).toBe("abc");
    expect(shown(grid(2, 2), "abcde")).toBe("ab|c|d|e");
    expect(shown(grid(3, 1), "a")).toBe("a||");
  });

  test("놓인 그룹은 제 칸 순서를 지키고, 새 그룹은 목록에서 이웃한 그룹 옆으로 간다", () => {
    expect(shown(grid(3, 1, ["b", "a"], [], ["c"]), "abcd")).toBe("ba||cd");
    expect(shown(grid(2, 1, ["a"], ["b"]), "acb")).toBe("ac|b");
  });

  test("지워진 그룹은 보이지 않는다", () => {
    expect(shown(grid(2, 1, ["x", "a"], ["y"]), "a")).toBe("a|");
  });
});

test("저장할 배열은 겹친 그룹과 끝의 빈 칸을 빼고, 빈 한 칸이면 없앤다", () => {
  expect(normalizeWatchGrid(grid(2, 2, ["a"], ["a", "b"], [], []))).toEqual(grid(2, 2, ["a"], ["b"]));
  expect(normalizeWatchGrid(grid(1, 1, []))).toBeUndefined();
  expect(normalizeWatchGrid(grid(1, 1, ["a"], ["b"]))).toEqual(grid(1, 1, ["a"], ["b"]));
});

test.each([
  ["열이 12를 넘음", { cols: 13, rows: 1, cells: [] }],
  ["행이 4를 넘음", { cols: 1, rows: 5, cells: [] }],
  ["열이 정수가 아님", { cols: 1.5, rows: 1, cells: [] }],
  ["칸이 48개를 넘음", { cols: 12, rows: 4, cells: Array.from({ length: 49 }, () => []) }],
  ["빈 그룹 id", { cols: 1, rows: 1, cells: [[""]] }],
  ["64바이트를 넘는 그룹 id", { cols: 1, rows: 1, cells: [["x".repeat(65)]] }],
])("잘못된 배열을 거절한다: %s", (_name, value) => {
  expect(isWatchGrid(value)).toBe(false);
});

describe("slots 도우미", () => {
  test("isWatchGrid와 normalizeWatchGrid는 선택적 cells와 slots 중복·꼬리 null·빈 slots를 처리한다", () => {
    expect(isWatchGrid({ cols: 1, rows: 1 })).toBe(true);
    expect(isWatchGrid({ cols: 2, rows: 1, slots: ["L1", null] })).toBe(true);
    expect(isWatchGrid({ cols: 1, rows: 1, slots: [""] })).toBe(false);
    expect(isWatchGrid({ cols: 1, rows: 1, slots: ["x".repeat(65)] })).toBe(false);
    expect(isWatchGrid({ cols: 1, rows: 1, slots: Array.from({ length: 49 }, () => null) })).toBe(false);

    expect(normalizeWatchGrid({ cols: 1, rows: 1, slots: [] })).toEqual({ cols: 1, rows: 1, slots: [] });
    expect(normalizeWatchGrid({ cols: 1, rows: 1, slots: [null, null] })).toEqual({ cols: 1, rows: 1, slots: [] });
    expect(normalizeWatchGrid({ cols: 2, rows: 2, slots: ["L1", "L2", "L1", null] })).toEqual({ cols: 2, rows: 2, slots: ["L1", "L2"] });
    expect(sameWatchGrid({ cols: 1, rows: 1, slots: [] }, { cols: 1, rows: 1 })).toBe(false);
    expect(sameWatchGrid({ cols: 1, rows: 1, slots: ["L1"] }, { cols: 1, rows: 1, slots: ["L1"] })).toBe(true);
  });

  test("resolveCellSlots와 visibleCellSlots는 미초기화·없는 목록·중복 목록을 정리한다", () => {
    expect(resolveCellSlots(DEFAULT_WATCH_GRID, ["L1", "L2"])).toEqual(["L1"]);
    expect(resolveCellSlots(DEFAULT_WATCH_GRID, [])).toEqual([null]);
    expect(resolveCellSlots({ cols: 2, rows: 2, slots: ["L1", "gone", "L1", "L2"] }, ["L1", "L2"])).toEqual(["L1", null, null, "L2"]);
    expect(visibleCellSlots({ cols: 2, rows: 1, slots: ["L1", "L2", "L3"] }, ["L1", "L2", "L3"])).toEqual(["L1", "L2"]);
    expect(visibleCellSlots({ cols: 2, rows: 2, slots: ["L1"] }, ["L1"])).toEqual(["L1", null, null, null]);
  });

  test("assignCellSlot은 보이는 칸끼리 자리를 바꾸고, 숨은 칸의 목록을 꺼내면 원래 숨은 칸만 비운다", () => {
    const known = ["L1", "L2", "L3"];
    const base: WatchGrid = { cols: 2, rows: 1, slots: ["L1", "L2", "L3"] };
    expect(assignCellSlot(base, 0, "L2", known)).toEqual({ cols: 2, rows: 1, slots: ["L2", "L1", "L3"] });
    expect(assignCellSlot(base, 0, "L3", known)).toEqual({ cols: 2, rows: 1, slots: ["L3", "L2"] });
    expect(assignCellSlot(base, 1, null, known)).toEqual({ cols: 2, rows: 1, slots: ["L1", null, "L3"] });
  });

  test("resizeWatchGridSlots는 줄였다 늘려도 숨은 칸을 보존하고 hiddenSlotCount가 이를 센다", () => {
    const known = ["L1", "L2", "L3", "L4"];
    const wide: WatchGrid = { cols: 2, rows: 2, slots: known };
    const narrow = resizeWatchGridSlots(wide, 1, 1, known);
    expect(narrow).toEqual({ cols: 1, rows: 1, slots: known });
    expect(hiddenSlotCount(narrow, 1, 1, known)).toBe(3);
    expect(resizeWatchGridSlots(narrow, 2, 2, known)).toEqual(wide);
    expect(resizeWatchGridSlots(DEFAULT_WATCH_GRID, 2, 1, known)).toEqual({ cols: 2, rows: 1, slots: ["L1"] });
    expect(cellOfList(narrow.slots!, 1, "L1")).toBe(0);
    expect(cellOfList(narrow.slots!, 1, "L2")).toBeNull();
  });

  test("clearListFromGrid는 지운 목록을 빈 칸으로 바꾸고 미초기화 첫 목록도 명시적 빈 slots로 만든다", () => {
    expect(clearListFromGrid({ cols: 2, rows: 1, slots: ["L1", "L2"] }, "L1", ["L1", "L2"])).toEqual({ cols: 2, rows: 1, slots: [null, "L2"] });
    expect(clearListFromGrid({ cols: 1, rows: 1, slots: ["L1"] }, "L1", ["L1", "L2"])).toEqual({ cols: 1, rows: 1, slots: [] });
    expect(clearListFromGrid(DEFAULT_WATCH_GRID, "L1", ["L1", "L2"])).toEqual({ cols: 1, rows: 1, slots: [] });
  });
});
