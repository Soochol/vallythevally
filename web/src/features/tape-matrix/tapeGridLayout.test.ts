import { describe, expect, it } from "vitest";
import { MAX_ROW_HEIGHT, MIN_CELL_WIDTH, MIN_ROW_HEIGHT, TAPE_DEPTH, tapeCellMinHeight, tapeLayoutNote, tapeRowHeight, tapeScrollAxes, type TapeGridMetrics } from "./tapeGridLayout";

const METRICS: TapeGridMetrics = { gridPad: 6, gridGap: 6, cardHeadHeight: 28, cardFootHeight: 18 };

describe("tapeRowHeight", () => {
  it("는 창 높이에서 칸 머리·꼬리·테두리를 뺀 나머지를 20줄로 나눈 내림값이다", () => {
    expect(tapeRowHeight({ width: 900, height: 800 }, { cols: 2, rows: 2 }, true, METRICS)).toBe(17);
    expect(tapeRowHeight({ width: 900, height: 800 }, { cols: 2, rows: 2 }, false, METRICS)).toBe(18);
  });

  it("는 낮은 창에서도 14px 밑으로 내려가지 않는다", () => {
    expect(tapeRowHeight({ width: 900, height: 300 }, { cols: 2, rows: 2 }, true, METRICS)).toBe(MIN_ROW_HEIGHT);
    expect(tapeRowHeight({ width: 900, height: 10 }, { cols: 10, rows: 5 }, true, METRICS)).toBe(MIN_ROW_HEIGHT);
  });

  it("는 큰 창에서도 22px 위로 올라가지 않는다", () => {
    expect(tapeRowHeight({ width: 900, height: 3000 }, { cols: 2, rows: 2 }, true, METRICS)).toBe(MAX_ROW_HEIGHT);
  });

  it("는 창 너비를 보지 않는다", () => {
    const narrow = tapeRowHeight({ width: 200, height: 800 }, { cols: 3, rows: 2 }, true, METRICS);
    const wide = tapeRowHeight({ width: 2000, height: 800 }, { cols: 3, rows: 2 }, true, METRICS);
    expect(narrow).toBe(wide);
  });

  it("는 행이 많을수록 줄 높이를 줄인다", () => {
    const rows = [1, 2, 3, 5].map((count) => tapeRowHeight({ width: 900, height: 900 }, { cols: 2, rows: count }, true, METRICS));
    expect(rows).toEqual([...rows].sort((a, b) => b - a));
    expect(rows[0]).toBe(MAX_ROW_HEIGHT);
    expect(rows.at(-1)).toBe(MIN_ROW_HEIGHT);
  });
});

describe("tapeCellMinHeight", () => {
  it("는 호가 20줄과 머리·꼬리·테두리를 더한 높이다", () => {
    expect(tapeCellMinHeight(MIN_ROW_HEIGHT, true, METRICS)).toBe(28 + 18 + 2 + 2 * TAPE_DEPTH * 14);
    expect(tapeCellMinHeight(MIN_ROW_HEIGHT, false, METRICS)).toBe(28 + 2 + 2 * TAPE_DEPTH * 14);
  });
});

describe("tapeScrollAxes", () => {
  it("는 2×2가 넉넉한 창에는 스크롤 축이 없다", () => {
    expect(tapeScrollAxes({ width: 400, height: 800 }, { cols: 2, rows: 2 }, true, METRICS)).toEqual({ horizontal: false, vertical: false });
  });

  it("는 모자라는 축만 스크롤로 알린다", () => {
    expect(tapeScrollAxes({ width: 400, height: 400 }, { cols: 2, rows: 2 }, true, METRICS)).toEqual({ horizontal: false, vertical: true });
    expect(tapeScrollAxes({ width: 400, height: 3000 }, { cols: 10, rows: 1 }, true, METRICS)).toEqual({ horizontal: true, vertical: false });
    expect(tapeScrollAxes({ width: 400, height: 400 }, { cols: 10, rows: 5 }, true, METRICS)).toEqual({ horizontal: true, vertical: true });
  });

  it("는 열 최소 너비에 정확히 맞는 창은 스크롤하지 않는다", () => {
    const exact = 3 * MIN_CELL_WIDTH + 2 * METRICS.gridGap + 2 * METRICS.gridPad;
    expect(tapeScrollAxes({ width: exact, height: 3000 }, { cols: 3, rows: 1 }, true, METRICS).horizontal).toBe(false);
    expect(tapeScrollAxes({ width: exact - 1, height: 3000 }, { cols: 3, rows: 1 }, true, METRICS).horizontal).toBe(true);
  });
});

describe("tapeLayoutNote", () => {
  const none = { horizontal: false, vertical: false };

  it("는 가려지는 종목 수를 먼저 알린다", () => {
    expect(tapeLayoutNote(3, { horizontal: true, vertical: true })).toBe("3종목이 가려집니다. 다시 늘리면 돌아옵니다.");
  });

  it("는 가려지는 종목이 없으면 스크롤 방향을 알린다", () => {
    expect(tapeLayoutNote(0, { horizontal: true, vertical: true })).toBe("지금 창 크기에서는 가로와 세로로 스크롤합니다.");
    expect(tapeLayoutNote(0, { horizontal: true, vertical: false })).toBe("지금 창 크기에서는 가로로 스크롤합니다.");
    expect(tapeLayoutNote(0, { horizontal: false, vertical: true })).toBe("지금 창 크기에서는 세로로 스크롤합니다.");
    expect(tapeLayoutNote(0, none)).toBe("지금 창에 다 들어갑니다.");
  });
});
