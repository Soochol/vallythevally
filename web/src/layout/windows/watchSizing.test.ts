import { expect, test } from "vitest";
import { watchBoardMetrics, watchBoardMinSize } from "../../features/watch/watchBoardLayout";
import { DENSITY_SCALE, densitySpec } from "../../persist/density";
import { WATCH_CELL_LINE_PX, watchBoardMinWidth, watchCellMinWidth, watchMinColumnWidth, watchWindowMinWidth } from "./watchSizing";

test("1×1 관심종목은 추가 최소 폭을 두지 않아 기본 220px을 유지한다", () => {
  const compact = densitySpec("compact");
  expect(watchWindowMinWidth(undefined, compact, 10)).toBeUndefined();
  expect(watchWindowMinWidth({ cols: 1, rows: 1 }, compact, 10)).toBeUndefined();
  expect(watchBoardMinWidth(1, 1, 252)).toBe(0);
});

test("다중 칸 관심종목의 최소 폭은 보드 최소 폭에 보드 세로 스크롤바 여유를 더한 값이다", () => {
  for (const spec of DENSITY_SCALE) {
    for (const scrollbarPx of [0, 4, 10]) {
      const cellMin = watchCellMinWidth(spec, scrollbarPx);
      expect(cellMin).toBe(watchMinColumnWidth(spec.rowFontPx, spec.winPadXPx) + scrollbarPx);
      const metrics = watchBoardMetrics(spec, scrollbarPx, false);
      expect(metrics.cellMinWidth).toBe(cellMin);
      expect(metrics.boardInsetX).toBe(scrollbarPx);

      for (const grid of [{ cols: 2, rows: 1 }, { cols: 3, rows: 1 }, { cols: 2, rows: 2 }]) {
        const boardMin = watchBoardMinSize(grid, metrics).width;
        expect(boardMin).toBe(grid.cols * (cellMin + WATCH_CELL_LINE_PX));
        expect(watchWindowMinWidth(grid, spec, scrollbarPx)).toBe(boardMin + scrollbarPx);
      }
    }
  }
});

test("음수 스크롤바 폭은 0으로 처리한다", () => {
  const compact = densitySpec("compact");
  expect(watchCellMinWidth(compact, -4)).toBe(watchCellMinWidth(compact, 0));
  expect(watchWindowMinWidth({ cols: 2, rows: 1 }, compact, -4)).toBe(watchWindowMinWidth({ cols: 2, rows: 1 }, compact, 0));
});
