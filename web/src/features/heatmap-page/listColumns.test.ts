import { describe, expect, test } from "vitest";
import { balanceColumns, groupLines, LIST_COLUMN_MIN_PX, planListColumns } from "./listColumns";

const heights = (lines: readonly number[], columns: number[][]) => columns.map((column) => column.reduce((sum, index) => sum + lines[index]!, 0));

describe("balanceColumns", () => {
  test("순서를 지킨 채 가장 높은 열이 가장 낮아지게 나눈다", () => {
    const lines = [10, 4, 4, 4, 10];
    const columns = balanceColumns(lines, 2);
    expect(columns).toEqual([[0, 1, 2], [3, 4]]);
    expect(Math.max(...heights(lines, columns))).toBe(18);
  });

  test("열마다 그룹이 이어지고 모두 한 번씩만 놓인다", () => {
    const lines = [3, 7, 2, 9, 4, 4, 6, 1, 8];
    const columns = balanceColumns(lines, 3);
    expect(columns).toHaveLength(3);
    expect(columns.flat()).toEqual(lines.map((_, index) => index));
    expect(Math.max(...heights(lines, columns))).toBe(17);
  });

  test("그룹이 열보다 적으면 남은 열은 비어 있다", () => {
    expect(balanceColumns([5, 6], 4)).toEqual([[0], [1], [], []]);
  });

  test("그룹이 없거나 열이 하나면 한 열에 모두 놓인다", () => {
    expect(balanceColumns([], 3)).toEqual([[], [], []]);
    expect(balanceColumns([2, 3, 4], 1)).toEqual([[0, 1, 2]]);
    expect(balanceColumns([2, 3], 0)).toEqual([[0, 1]]);
  });

  test("가장 높은 그룹 하나가 열 높이의 하한이다", () => {
    expect(balanceColumns([30, 1, 1, 1], 2)).toEqual([[0], [1, 2, 3]]);
  });
});

test("그룹 줄 수는 머리와 행 수이고 접히면 머리만, 빈 테마는 빈 안내 줄을 더한다", () => {
  expect(groupLines(5, false)).toBe(7);
  expect(groupLines(5, true)).toBe(2);
  expect(groupLines(0, false)).toBe(4);
});

describe("planListColumns", () => {
  test("넓으면 최소 열 폭으로 나눈 수만큼 강도 칩 열을 둔다", () => {
    expect(planListColumns(LIST_COLUMN_MIN_PX * 3 + 10, false)).toEqual({ layout: "chip", count: 3 });
    expect(planListColumns(LIST_COLUMN_MIN_PX, false)).toEqual({ layout: "chip", count: 1 });
  });

  test("휴대폰이거나 한 열 폭보다 좁으면 2줄 압축 한 열이다", () => {
    expect(planListColumns(1200, true)).toEqual({ layout: "stacked", count: 1 });
    expect(planListColumns(LIST_COLUMN_MIN_PX - 1, false)).toEqual({ layout: "stacked", count: 1 });
  });

  test("폭을 아직 재지 못했으면 강도 칩 한 열이다", () => {
    expect(planListColumns(0, false)).toEqual({ layout: "chip", count: 1 });
  });
});
