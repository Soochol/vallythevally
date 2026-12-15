import { describe, expect, it } from "vitest";
import { priceToneClass } from "./TapeCard";
import { appendFromGroup, collectWatchlistEntries, fillFromGroup, groupStockSymbols } from "./TapeGroupMenu";
import { MAX_TAPE_MATRIX_SYMBOLS } from "./legacyConfig";
import { maxFitColumns, tapeGridLayout } from "./tapeGridLayout";

describe("priceToneClass", () => {
  it("전일종가 대비 상승 호가는 매도·매수 구분 없이 tm-up을 반환한다", () => {
    expect(priceToneClass(77_000, 70_000)).toBe("tm-up");
  });

  it("전일종가 대비 하락 호가는 매도·매수 구분 없이 tm-down을 반환한다", () => {
    expect(priceToneClass(63_000, 70_000)).toBe("tm-down");
  });

  it("전일종가와 같거나 기준가가 없으면 빈 클래스를 반환한다", () => {
    expect(priceToneClass(70_000, 70_000)).toBe("");
    expect(priceToneClass(70_000, null)).toBe("");
    expect(priceToneClass(70_000, 0)).toBe("");
  });
});

describe("tapeGridLayout", () => {
  it("좁은 창 폭에서는 들어가는 최대 열 수만 허용한다", () => {
    expect(maxFitColumns(360)).toBe(2);
    expect(maxFitColumns(540)).toBe(3);
    expect(maxFitColumns(720)).toBe(4);
  });

  it("자동 열 수는 빈 칸 카드가 없을 때 종목 수를 넘지 않는다", () => {
    const one = tapeGridLayout({ bodyWidth: 720, bodyHeight: 434, count: 1, cols: "auto", depth: "fit", showTotals: true });
    expect(one.cols).toBe(1);
    const two = tapeGridLayout({ bodyWidth: 720, bodyHeight: 434, count: 2, cols: "auto", depth: "fit", showTotals: true });
    expect(two.cols).toBe(2);
  });

  it("기본 크기 720×500·1종목에서 맞춤 단수는 10단과 18px 행 높이를 고른다", () => {
    const layout = tapeGridLayout({ bodyWidth: 718, bodyHeight: 434, count: 1, cols: "auto", depth: "fit", showTotals: true });
    expect(layout.depth).toBe(10);
    expect(layout.rowHeight).toBe(18);
    expect(layout.scroll).toBe(false);
  });

  it("기본 크기 720×500·8종목에서 맞춤 단수는 최소 5단을 유지하고 스크롤이 생긴다", () => {
    const layout = tapeGridLayout({ bodyWidth: 718, bodyHeight: 434, count: 8, cols: "auto", depth: "fit", showTotals: true });
    expect(layout.depth).toBe(5);
    expect(layout.scroll).toBe(true);
  });

  it("18px로 10단이 안 들어가지만 16px로 더 많은 단수가 들어가면 16px 행 높이로 대체한다", () => {
    const layout = tapeGridLayout({ bodyWidth: 718, bodyHeight: 520, count: 4, cols: "auto", depth: "fit", showTotals: true });
    expect(layout.rowHeight).toBe(16);
    expect(layout.depth).toBe(6);
  });

  it("창 높이가 매우 작아도 맞춤 단수는 5단 밑으로 내려가지 않는다", () => {
    const layout = tapeGridLayout({ bodyWidth: 360, bodyHeight: 180, count: 2, cols: "auto", depth: "fit", showTotals: true });
    expect(layout.depth).toBe(5);
    expect(layout.scroll).toBe(true);
  });
});

describe("TapeGroupMenu helpers", () => {
  it("지수와 잘못된 코드를 빼고 중복을 제거한다", () => {
    expect(groupStockSymbols(["IDX:001", "005930", "005930", "000660", "BAD", "0001A0"])).toEqual([
      "005930",
      "000660",
      "0001A0",
    ]);
  });

  it("12종목을 넘으면 앞 12종목만 취하고 잘린 수를 돌려준다", () => {
    const fourteen = Array.from({ length: 14 }, (_, index) => String(100000 + index));
    const filled = fillFromGroup(["IDX:001", ...fourteen]);
    expect(filled.symbols).toHaveLength(MAX_TAPE_MATRIX_SYMBOLS);
    expect(filled.total).toBe(14);
    expect(filled.truncated).toBe(2);
  });

  it("더하기는 이미 있는 종목을 건너뛰고 남은 자리만큼만 추가한다", () => {
    const current = Array.from({ length: 10 }, (_, index) => String(100000 + index));
    const source = [current[0]!, "200001", "200002", "200003", "IDX:001"];
    const result = appendFromGroup(current, source);
    expect(result.next).toHaveLength(12);
    expect(result.added).toBe(2);
    expect(result.skipped).toBe(1);
  });

  it("관심종목 목록과 그룹을 합쳐 항목 목록을 만든다", () => {
    const entries = collectWatchlistEntries([
      {
        id: "main",
        name: "기본",
        symbols: ["005930", "000660", "IDX:001"],
        groups: [
          { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
          { id: "g2", name: "빈그룹", symbols: ["IDX:001"] },
        ],
      },
    ]);
    expect(entries.map((e) => ({ id: e.id, name: e.name, count: e.symbols.length }))).toEqual([
      { id: "list:main", name: "기본", count: 2 },
      { id: "group:main:g1", name: "반도체", count: 2 },
    ]);
  });

  it("빈 칸 카드는 마지막 줄에 자리가 남을 때만 켜고 줄을 늘리지 않는다", () => {
    const one = tapeGridLayout({ bodyWidth: 720, bodyHeight: 434, count: 1, cols: "auto", depth: "fit", showTotals: true, allowGhost: true });
    expect(one.ghost).toBe(true);
    expect(one.cols).toBe(2);
    expect(one.rows).toBe(1);

    const three = tapeGridLayout({ bodyWidth: 720, bodyHeight: 434, count: 3, cols: "auto", depth: "fit", showTotals: true, allowGhost: true });
    expect(three.ghost).toBe(false);
    expect(three.cols).toBe(3);
    expect(three.rows).toBe(1);

    const full = tapeGridLayout({ bodyWidth: 720, bodyHeight: 434, count: 12, cols: "auto", depth: "fit", showTotals: true, allowGhost: true });
    expect(full.ghost).toBe(false);
  });
});
