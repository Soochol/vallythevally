import { describe, expect, test } from "vitest";
import {
  addGroupToCell,
  DEFAULT_WATCH_GRID,
  hiddenGroupCount,
  isWatchGrid,
  moveGroupToCell,
  normalizeWatchGrid,
  placeWatchGroups,
  resizeWatchGrid,
  revealHiddenGroups,
  type WatchGrid,
  type WatchGroupScope,
} from "./watchGrid";

const grid = (cols: number, rows: number, ...cells: string[][]): WatchGrid => ({ cols, rows, cells });
const scope = (ids: string, others = ""): WatchGroupScope => ({ groupIds: [...ids], knownGroupIds: new Set([...ids, ...others]) });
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

  test("이 목록에 없는 그룹은 보이지 않는다", () => {
    expect(shown(grid(2, 1, ["x", "a"], ["y"]), "a")).toBe("a|");
  });
});

describe("moveGroupToCell", () => {
  test("다른 칸의 끝이나 어느 그룹 앞으로 옮긴다", () => {
    const from = grid(2, 1, ["a", "b"], ["c", "d"]);
    expect(moveGroupToCell(from, scope("abcd"), "a", 1, null).cells).toEqual([["b"], ["c", "d", "a"]]);
    expect(moveGroupToCell(from, scope("abcd"), "a", 1, "d").cells).toEqual([["b"], ["c", "a", "d"]]);
    expect(moveGroupToCell(from, scope("abcd"), "b", 0, "a").cells).toEqual([["b", "a"], ["c", "d"]]);
  });

  test("칸 밖이나 모르는 그룹은 그대로 둔다", () => {
    const from = grid(2, 1, ["a"], ["b"]);
    expect(moveGroupToCell(from, scope("ab"), "a", 2, null)).toBe(from);
    expect(moveGroupToCell(from, scope("ab"), "z", 1, null)).toBe(from);
  });

  test("다른 목록이 쓰는 자리는 남기고, 지워진 그룹은 치운다", () => {
    expect(moveGroupToCell(grid(2, 1, ["a", "x"], ["z"]), scope("ab", "x"), "a", 1, null).cells).toEqual([["x"], ["b", "a"]]);
  });
});

test("새 그룹을 넣어도 나눠 담긴 다른 그룹은 움직이지 않는다", () => {
  expect(addGroupToCell(grid(3, 1), scope("abcn"), "n", 1).cells).toEqual([["a"], ["b", "n"], ["c"]]);
  expect(addGroupToCell(grid(3, 1), scope("abn"), "n", null).cells).toEqual([["a"], ["b"], ["n"]]);
});

describe("resizeWatchGrid", () => {
  test("한 칸에서 늘리면 그룹을 새 칸에 나눠 담는다", () => {
    expect(resizeWatchGrid(DEFAULT_WATCH_GRID, scope("abc"), 2, 1)).toEqual(grid(2, 1, ["a", "b"], ["c"]));
  });

  test("줄이면 사라진 칸의 그룹을 가려 두고, 다시 늘리면 원래 칸에 돌아온다", () => {
    const wide = grid(2, 2, ["a"], ["b"], ["c"], ["d"]);
    const narrow = resizeWatchGrid(wide, scope("abcd"), 2, 1);
    expect(hiddenGroupCount(placeWatchGroups(narrow, [..."abcd"]), 2)).toBe(2);
    expect(resizeWatchGrid(narrow, scope("abcd"), 2, 2)).toEqual(wide);
  });

  test("한 칸으로 줄여 가린 그룹은 다시 늘려도 나눠 담지 않는다", () => {
    const wide = grid(2, 1, ["a", "b"], ["c"]);
    const single = resizeWatchGrid(wide, scope("abc"), 1, 1);
    expect(single).toEqual(grid(1, 1, ["a", "b"], ["c"]));
    expect(resizeWatchGrid(single, scope("abc"), 2, 1)).toEqual(wide);
  });

  test("상한을 넘는 크기는 무시한다", () => {
    const from = grid(2, 1, ["a"]);
    expect(resizeWatchGrid(from, scope("a"), 13, 1)).toBe(from);
    expect(resizeWatchGrid(from, scope("a"), 2, 5)).toBe(from);
    expect(resizeWatchGrid(from, scope("a"), 12, 4)).toMatchObject({ cols: 12, rows: 4 });
  });
});

test("가려진 그룹은 행을 먼저 늘리고 4행을 넘으면 열을 늘려 다시 보인다", () => {
  expect(revealHiddenGroups(grid(2, 1, ["a"], [], [], ["b"]), scope("ab"))).toMatchObject({ cols: 2, rows: 2 });
  const deep = grid(1, 1, ...[..."abcdef"].map((id) => [id]));
  expect(revealHiddenGroups(deep, scope("abcdef"))).toEqual({ ...deep, cols: 2, rows: 3 });
  const open = grid(2, 1, ["a"], ["b"]);
  expect(revealHiddenGroups(open, scope("ab"))).toBe(open);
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
