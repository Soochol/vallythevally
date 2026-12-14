import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { windowId, type WindowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { priceToneClass } from "./TapeCard";
import { appendFromGroup, collectWatchlistEntries, fillFromGroup, groupStockSymbols } from "./TapeGroupMenu";
import { maxFitColumns, tapeGridLayout } from "./tapeGridLayout";
import {
  checkTapeMatrixAdd,
  DEFAULT_TAPE_MATRIX_SHOW,
  MAX_TAPE_MATRIX_SYMBOLS,
  normalizeTapeMatrixConfig,
  normalizeTapeMatrixShow,
  normalizeTapeMatrixShowOption,
  readLegacyTapeMatrixConfig,
  tapeMatrixAddNotice,
} from "../../layout/windows/tapeMatrixConfig";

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
  let originalLocalStorage: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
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

  afterEach(() => {
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("옛 {cols, symbols} localStorage 형식은 기본 depth(fit)와 기본 show로 읽는다", () => {
    const id = "tm-legacy" as WindowId;
    localStorage.setItem("vally:tape-matrix:tm-legacy", JSON.stringify({ cols: "3", symbols: ["005930", "000660"] }));
    expect(readLegacyTapeMatrixConfig(id)).toEqual({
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

  it("스토어 액션으로 영문 대문자가 섞인 6자리 종목코드를 추가하고 상한을 지킨다", () => {
    const id = windowId("tm-alpha");
    useLayoutStore.getState().load({
      ...DEFAULT_LAYOUT,
      windows: [...DEFAULT_LAYOUT.windows, { id, link: null, kind: "tape_matrix" }],
    });
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "0001A0")).toBe("added");
    const win = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
    expect(win && win.kind === "tape_matrix" ? win.symbols : null).toContain("0001A0");
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "0001A0")).toBe("duplicate");
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "BAD")).toBe("invalid");

    for (let i = 1; i <= MAX_TAPE_MATRIX_SYMBOLS - 2; i++) {
      expect(useLayoutStore.getState().addTapeMatrixSymbol(id, String(100000 + i))).toBe("added");
    }
    const fullWin = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
    expect(fullWin && fullWin.kind === "tape_matrix" ? fullWin.symbols : null).toHaveLength(MAX_TAPE_MATRIX_SYMBOLS);
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "999001")).toBe("limit");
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

describe("tapeMatrixConfig 공통 헬퍼", () => {
  it("show는 빠진 키를 기본값으로 채우고 기본값이면 생략한다", () => {
    expect(normalizeTapeMatrixShow({ rate: false, vi: "x" })).toEqual({ ...DEFAULT_TAPE_MATRIX_SHOW, rate: false });
    expect(normalizeTapeMatrixShowOption({ ...DEFAULT_TAPE_MATRIX_SHOW })).toBeUndefined();
    expect(normalizeTapeMatrixShowOption({ ...DEFAULT_TAPE_MATRIX_SHOW, skip: true })).toEqual({ ...DEFAULT_TAPE_MATRIX_SHOW, skip: true });
  });

  it("종목 추가 검사와 문구가 한 곳에서 나온다", () => {
    const full = Array.from({ length: MAX_TAPE_MATRIX_SYMBOLS }, (_, i) => String(100000 + i));
    expect(checkTapeMatrixAdd(["005930"], "005930")).toBe("duplicate");
    expect(checkTapeMatrixAdd(full, "005930")).toBe("limit");
    expect(checkTapeMatrixAdd(["005930"], "000660")).toBe("added");
    expect(tapeMatrixAddNotice("duplicate", "005930", "삼성전자")).toBe("삼성전자(005930)는 이미 호가 미니 그리드에 있습니다");
    expect(tapeMatrixAddNotice("duplicate", "005930")).toBe("005930는 이미 호가 미니 그리드에 있습니다");
    expect(tapeMatrixAddNotice("limit", "005930")).toBe(`최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목까지 감시할 수 있습니다`);
    expect(tapeMatrixAddNotice("added", "005930")).toBeNull();
  });
});
