import { describe, expect, test } from "vitest";
import {
  addGroupToCell,
  assignCellSlot,
  cellOfList,
  clearListFromGrid,
  DEFAULT_WATCH_GRID,
  hiddenGroupCount,
  hiddenSlotCount,
  hideGroup,
  isWatchGrid,
  keepOnlyGroups,
  moveGroupToCell,
  normalizeWatchGrid,
  placeWatchGroups,
  resizeWatchGrid,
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

describe("moveGroupToCell", () => {
  test("다른 칸의 끝이나 어느 그룹 앞으로 옮긴다", () => {
    const from = grid(2, 1, ["a", "b"], ["c", "d"]);
    expect(moveGroupToCell(from, [..."abcd"], "a", 1, null).cells).toEqual([["b"], ["c", "d", "a"]]);
    expect(moveGroupToCell(from, [..."abcd"], "a", 1, "d").cells).toEqual([["b"], ["c", "a", "d"]]);
    expect(moveGroupToCell(from, [..."abcd"], "b", 0, "a").cells).toEqual([["b", "a"], ["c", "d"]]);
  });

  test("칸 밖이나 모르는 그룹은 그대로 둔다", () => {
    const from = grid(2, 1, ["a"], ["b"]);
    expect(moveGroupToCell(from, [..."ab"], "a", 2, null)).toBe(from);
    expect(moveGroupToCell(from, [..."ab"], "z", 1, null)).toBe(from);
  });

  test("숨긴 그룹의 자리는 남기고, 지워진 그룹은 치운다", () => {
    expect(moveGroupToCell({ ...grid(2, 1, ["a", "x"], ["z"]), hidden: ["x"] }, [..."abx"], "a", 1, null).cells).toEqual([["b", "x"], ["a"]]);
  });
});

test("새 그룹을 넣어도 나눠 담긴 다른 그룹은 움직이지 않는다", () => {
  expect(addGroupToCell(grid(3, 1), [..."abcn"], "n", 1).cells).toEqual([["a"], ["b", "n"], ["c"]]);
  expect(addGroupToCell(grid(2, 1, ["a", "c"], ["b"]), [..."abcn"], "n", 0, "c").cells).toEqual([["a", "n", "c"], ["b"]]);
});

describe("resizeWatchGrid", () => {
  test("한 칸에서 늘리면 그룹은 첫 칸에 남고 새 칸은 비며, 도로 줄이면 기본값이 된다", () => {
    const wide = resizeWatchGrid(DEFAULT_WATCH_GRID, [..."abc"], 2, 1);
    expect(shown(wide, "abc")).toBe("abc|");
    expect(normalizeWatchGrid(resizeWatchGrid(wide, [..."abc"], 1, 1))).toBeUndefined();
  });

  test("줄이면 사라진 칸의 그룹을 가려 두고, 다시 늘리면 원래 칸에 돌아온다", () => {
    const wide = grid(2, 2, ["a"], ["b"], ["c"], ["d"]);
    const narrow = resizeWatchGrid(wide, [..."abcd"], 2, 1);
    expect(hiddenGroupCount(placeWatchGroups(narrow, [..."abcd"]), 2)).toBe(2);
    expect(resizeWatchGrid(narrow, [..."abcd"], 2, 2)).toEqual(wide);
  });

  test("한 칸으로 줄여 가린 그룹은 다시 늘리면 원래 칸에 돌아온다", () => {
    const wide = grid(2, 1, ["a", "b"], ["c"]);
    const single = resizeWatchGrid(wide, [..."abc"], 1, 1);
    expect(single).toEqual(grid(1, 1, ["a", "b"], ["c"]));
    expect(resizeWatchGrid(single, [..."abc"], 2, 1)).toEqual(wide);
  });

  test("상한을 넘는 크기는 무시한다", () => {
    const from = grid(2, 1, ["a"]);
    expect(resizeWatchGrid(from, [..."a"], 13, 1)).toBe(from);
    expect(resizeWatchGrid(from, [..."a"], 2, 5)).toBe(from);
    expect(resizeWatchGrid(from, [..."a"], 12, 4)).toMatchObject({ cols: 12, rows: 4 });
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

describe("숨긴 그룹", () => {
  const wide = grid(2, 1, ["a", "b"], ["c"]);

  test("숨겨도 다른 그룹은 제자리에 있고, 배열을 늘리면 원래 칸으로 돌아온다", () => {
    const hidden = hideGroup(wide, [..."abc"], "a");
    expect(shown(hidden, "abc")).toBe("b|c");
    expect(resizeWatchGrid(hidden, [..."abc"], 3, 1)).toEqual({ ...wide, cols: 3 });
  });

  test("자동으로 나눠 담긴 배열에서 숨겨도 나머지를 다시 나누지 않는다", () => {
    expect(shown(hideGroup(grid(3, 1), [..."abc"], "b"), "abc")).toBe("a||c");
  });

  test("배열을 줄이거나 칸 수를 그대로 두면 숨긴 채로 둔다", () => {
    const hidden = hideGroup(wide, [..."abc"], "a");
    expect(resizeWatchGrid(hidden, [..."abc"], 1, 2).hidden).toEqual(["a"]);
    expect(resizeWatchGrid(hidden, [..."abc"], 1, 1).hidden).toEqual(["a"]);
  });

  test("한 칸에서 숨긴 뒤 늘리면 모든 그룹이 목록 순서로 첫 칸에 보인다", () => {
    const hidden = hideGroup(DEFAULT_WATCH_GRID, [..."abc"], "b");
    expect(hidden).toEqual({ cols: 1, rows: 1, cells: [], hidden: ["b"] });
    expect(shown(resizeWatchGrid(hidden, [..."abc"], 2, 1), "abc")).toBe("abc|");
  });

  test("마지막으로 보이는 그룹은 숨기지 않는다", () => {
    const only = { ...DEFAULT_WATCH_GRID, hidden: ["a"] };
    expect(hideGroup(only, [..."ab"], "b")).toBe(only);
  });
});

test("옛 목록을 보던 창은 그 목록의 그룹만 남기고, 남길 그룹이 없으면 모두 보인다", () => {
  expect(keepOnlyGroups(undefined, [..."abc"], ["b"])).toEqual({ cols: 1, rows: 1, cells: [], hidden: ["a", "c"] });
  expect(keepOnlyGroups(grid(2, 1), [..."ab"], [..."ab"])).toEqual(grid(2, 1));
  expect(keepOnlyGroups(undefined, [..."ab"], ["z"])).toBeUndefined();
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
