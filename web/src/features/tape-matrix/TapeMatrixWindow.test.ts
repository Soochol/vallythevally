import { beforeEach, describe, expect, it } from "vitest";
import type { WindowId } from "../../layout/kinds";
import {
  addSymbolToTapeMatrix,
  loadTapeMatrixConfig,
  MAX_TAPE_MATRIX_SYMBOLS,
  maxFitColumns,
  priceToneClass,
} from "./TapeMatrixWindow";
import { tapeGridLayout } from "./tapeGridLayout";
import { DEFAULT_TAPE_MATRIX_SHOW, normalizeTapeMatrixConfig } from "./tapeMatrixConfig";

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

describe("tapeMatrixConfig", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
        clear: () => store.clear(),
      },
      configurable: true,
    });
  });

  it("옛 {cols, symbols} 형식은 기본 depth(fit)와 기본 show로 읽는다", () => {
    const id = "tm-legacy" as WindowId;
    localStorage.setItem("vally:tape-matrix:tm-legacy", JSON.stringify({ cols: "3", symbols: ["005930", "000660"] }));
    expect(loadTapeMatrixConfig(id)).toEqual({
      cols: "3",
      depth: "fit",
      show: DEFAULT_TAPE_MATRIX_SHOW,
      symbols: ["005930", "000660"],
    });
  });

  it("잘못된 depth·show·cols 값은 기본값으로 떨어뜨리고 12종목 초과와 중복을 정리한다", () => {
    const many = Array.from({ length: 15 }, (_, index) => String(100000 + index));
    const normalized = normalizeTapeMatrixConfig({
      cols: "9",
      depth: "7",
      show: { rate: "yes", bars: false, totals: 1, vi: false, skip: true },
      symbols: ["005930", "005930", "INVALID", ...many],
    });
    expect(normalized).toEqual({
      cols: "auto",
      depth: "fit",
      show: { rate: true, bars: false, totals: true, vi: false, skip: true },
      symbols: ["005930", ...many.slice(0, MAX_TAPE_MATRIX_SYMBOLS - 1)],
    });
  });

  it("영문 대문자가 섞인 6자리 종목코드를 추가하고 불러온다", () => {
    const id = "tm-alpha" as WindowId;
    expect(addSymbolToTapeMatrix(id, "0001A0")).toBe("added");
    expect(loadTapeMatrixConfig(id).symbols).toContain("0001A0");
    expect(addSymbolToTapeMatrix(id, "0001A0")).toBe("duplicate");
    expect(addSymbolToTapeMatrix(id, "BAD")).toBe("invalid");
  });

  it("종목 수 상한에 도달하면 추가를 limit으로 거절한다", () => {
    const id = "tm-limit" as WindowId;
    for (let i = 1; i <= MAX_TAPE_MATRIX_SYMBOLS - 1; i++) {
      expect(addSymbolToTapeMatrix(id, String(100000 + i))).toBe("added");
    }
    expect(loadTapeMatrixConfig(id).symbols).toHaveLength(MAX_TAPE_MATRIX_SYMBOLS);
    expect(addSymbolToTapeMatrix(id, "999001")).toBe("limit");
  });
});
