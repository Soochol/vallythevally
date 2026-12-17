import { describe, expect, test } from "vitest";
import {
  addGroupToCell,
  DEFAULT_WATCH_GRID,
  hiddenGroupCount,
  hideGroup,
  isWatchGrid,
  keepOnlyGroups,
  moveGroupToCell,
  normalizeWatchGrid,
  placeWatchGroups,
  resizeWatchGrid,
  showAllGroups,
  showGroup,
  unseenGroups,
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

  test("놓인 그룹은 제 칸 순서를 지키고, 새 그룹은 첫 빈 칸이나 첫 칸으로 간다", () => {
    expect(shown(grid(3, 1, ["b", "a"], [], ["c"]), "abcd")).toBe("ba|d|c");
    expect(shown(grid(2, 1, ["a"], ["b"]), "abc")).toBe("ac|b");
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
    expect(moveGroupToCell({ ...grid(2, 1, ["a", "x"], ["z"]), hidden: ["x"] }, [..."abx"], "a", 1, null).cells).toEqual([["x"], ["b", "a"]]);
  });
});

test("새 그룹을 넣어도 나눠 담긴 다른 그룹은 움직이지 않는다", () => {
  expect(addGroupToCell(grid(3, 1), [..."abcn"], "n", 1).cells).toEqual([["a"], ["b", "n"], ["c"]]);
  expect(addGroupToCell(grid(3, 1), [..."abn"], "n", null).cells).toEqual([["a"], ["b"], ["n"]]);
});

describe("resizeWatchGrid", () => {
  test("한 칸에서 늘리면 그룹을 새 칸에 나눠 담는다", () => {
    expect(resizeWatchGrid(DEFAULT_WATCH_GRID, [..."abc"], 2, 1)).toEqual(grid(2, 1, ["a", "b"], ["c"]));
  });

  test("줄이면 사라진 칸의 그룹을 가려 두고, 다시 늘리면 원래 칸에 돌아온다", () => {
    const wide = grid(2, 2, ["a"], ["b"], ["c"], ["d"]);
    const narrow = resizeWatchGrid(wide, [..."abcd"], 2, 1);
    expect(hiddenGroupCount(placeWatchGroups(narrow, [..."abcd"]), 2)).toBe(2);
    expect(resizeWatchGrid(narrow, [..."abcd"], 2, 2)).toEqual(wide);
  });

  test("한 칸으로 줄여 가린 그룹은 다시 늘려도 나눠 담지 않는다", () => {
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

test("가려진 그룹은 행을 먼저 늘리고 4행을 넘으면 열을 늘려 다시 보인다", () => {
  expect(showAllGroups(grid(2, 1, ["a"], [], [], ["b"]), [..."ab"])).toMatchObject({ cols: 2, rows: 2 });
  const deep = grid(1, 1, ...[..."abcdef"].map((id) => [id]));
  expect(showAllGroups(deep, [..."abcdef"])).toEqual({ ...deep, cols: 2, rows: 3 });
  const open = grid(2, 1, ["a"], ["b"]);
  expect(showAllGroups(open, [..."ab"])).toEqual(open);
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

  test("숨겨도 다른 그룹은 제자리에 있고, 모두 보이면 원래 칸으로 돌아온다", () => {
    const hidden = hideGroup(wide, [..."abc"], "a");
    expect(shown(hidden, "abc")).toBe("b|c");
    expect(unseenGroups(hidden, [..."abc"])).toEqual(["a"]);
    expect(shown(showAllGroups(hidden, [..."abc"]), "abc").split("|")[0]!.split("").sort()).toEqual(["a", "b"]);
  });

  test("자동으로 나눠 담긴 배열에서 숨겨도 나머지를 다시 나누지 않는다", () => {
    expect(shown(hideGroup(grid(3, 1), [..."abc"], "b"), "abc")).toBe("a||c");
  });

  test("한 칸에서 숨겼다 보이면 목록 순서로 돌아가 기본값이 된다", () => {
    const hidden = hideGroup(DEFAULT_WATCH_GRID, [..."abc"], "b");
    expect(hidden).toEqual({ cols: 1, rows: 1, cells: [], hidden: ["b"] });
    expect(normalizeWatchGrid(showGroup(hidden, [..."abc"], "b"))).toBeUndefined();
  });

  test("마지막으로 보이는 그룹은 숨기지 않는다", () => {
    const only = { ...DEFAULT_WATCH_GRID, hidden: ["a"] };
    expect(hideGroup(only, [..."ab"], "b")).toBe(only);
  });

  test("사라진 칸의 그룹 하나만 골라 보이면 배열은 그대로 두고 보이는 칸에 놓는다", () => {
    expect(shown(showGroup(grid(2, 1, ["a"], [], ["b"], ["c"]), [..."abc"], "c"), "abc")).toBe("a|c|b|");
  });
});

test("옛 목록을 보던 창은 그 목록의 그룹만 남기고, 남길 그룹이 없으면 모두 보인다", () => {
  expect(keepOnlyGroups(undefined, [..."abc"], ["b"])).toEqual({ cols: 1, rows: 1, cells: [], hidden: ["a", "c"] });
  expect(keepOnlyGroups(grid(2, 1), [..."ab"], [..."ab"])).toEqual(grid(2, 1));
  expect(keepOnlyGroups(undefined, [..."ab"], ["z"])).toBeUndefined();
});
