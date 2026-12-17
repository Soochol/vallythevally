import { expect, test } from "vitest";
import { densitySpec } from "../../persist/density";
import { watchBoardMetrics, watchBoardMinSize, watchBoardScrollAxes } from "./watchBoardLayout";

const METRICS = watchBoardMetrics(densitySpec("compact"), 10, false);

test("칸은 이름과 시세가 들어가는 폭에 스크롤 홈을 더한 폭, 그룹 머리와 세 줄 높이 밑으로 줄지 않는다", () => {
  expect(METRICS.cellMinWidth).toBe(252);
  expect(METRICS.gap).toBe(6);
  expect(watchBoardMetrics(densitySpec("compact"), 10, true).cellMinHeight).toBe(METRICS.cellMinHeight + 22);
  expect(watchBoardMinSize({ cols: 2, rows: 1 }, METRICS).width).toBe(252 * 2 + 6 * 3);
});

test("한 칸이면 최소 크기를 두지 않는다", () => {
  expect(watchBoardMinSize({ cols: 1, rows: 1 }, METRICS)).toEqual({ width: 0, height: 0 });
});

test("창보다 최소 크기가 큰 쪽으로만 스크롤한다", () => {
  expect(watchBoardScrollAxes({ width: 522, height: 2000 }, { cols: 2, rows: 1 }, METRICS)).toEqual({ horizontal: false, vertical: false });
  expect(watchBoardScrollAxes({ width: 521, height: 2000 }, { cols: 2, rows: 1 }, METRICS)).toEqual({ horizontal: true, vertical: false });
  expect(watchBoardScrollAxes({ width: 4000, height: 300 }, { cols: 2, rows: 3 }, METRICS)).toEqual({ horizontal: false, vertical: true });
});
