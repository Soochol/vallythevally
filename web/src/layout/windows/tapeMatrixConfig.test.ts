import { afterEach, describe, expect, it, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { windowId } from "../kinds";
import {
  DEFAULT_TAPE_GRID,
  DEFAULT_TAPE_MATRIX_SHOW,
  MAX_TAPE_CELLS,
  MAX_TAPE_COLS,
  MAX_TAPE_ROWS,
  type TapeGrid,
  addSymbolToTapeMatrixFields,
  clearCell,
  clearGrid,
  discardLegacyTapeMatrixConfig,
  firstEmptyCell,
  gridFromLegacy,
  hasStoredTapeMatrixFields,
  hiddenSymbolCount,
  isTapeMatrixDraftFields,
  patchTapeMatrixFields,
  putSymbol,
  readLegacyTapeMatrixConfig,
  resizeGrid,
  resolveTapeMatrixConfig,
  restoreTapeMatrixFields,
  revealHidden,
  setCellVenue,
  tapeMatrixAddNotice,
} from "./tapeMatrixConfig";

const code = (n: number): SymbolCode => String(100000 + n);
const codes = (count: number): SymbolCode[] => Array.from({ length: count }, (_, n) => code(n));
const grid = (cols: number, rows: number, cells: TapeGrid["cells"] = []): TapeGrid => ({ cols, rows, cells });

describe("새 창의 기본 배열", () => {
  it("2열 2행의 빈 칸이다", () => {
    expect(DEFAULT_TAPE_GRID).toEqual({ cols: 2, rows: 2, cells: [] });
    expect([MAX_TAPE_COLS, MAX_TAPE_ROWS, MAX_TAPE_CELLS]).toEqual([10, 5, 50]);
  });

  it("저장된 설정이 없으면 기본 배열과 기본 표시 설정으로 푼다", () => {
    expect(resolveTapeMatrixConfig(undefined)).toEqual({ grid: DEFAULT_TAPE_GRID, show: DEFAULT_TAPE_MATRIX_SHOW });
    expect(resolveTapeMatrixConfig({})).toEqual({ grid: DEFAULT_TAPE_GRID, show: DEFAULT_TAPE_MATRIX_SHOW });
  });
});

describe("gridFromLegacy", () => {
  it("종목이 없으면 열 설정과 상관없이 2×2 빈 칸이다", () => {
    for (const cols of [undefined, "auto", "2", "3", "4"] as const) {
      expect(gridFromLegacy([], cols)).toEqual({ cols: 2, rows: 2, cells: [] });
    }
    expect(gridFromLegacy(undefined, "3")).toEqual({ cols: 2, rows: 2, cells: [] });
  });

  it("종목 0~12개와 열 자동·2·3·4의 모든 조합에서 종목이 순서대로 빠짐없이 10×5 안에 들어간다", () => {
    for (let count = 0; count <= 12; count += 1) {
      for (const cols of ["auto", "2", "3", "4"] as const) {
        const symbols = codes(count);
        const converted = gridFromLegacy(symbols, cols);
        const label = `${count}종목 열 ${cols}`;
        expect(converted.cells.map((cell) => cell?.symbol), label).toEqual(symbols);
        expect(converted.cols, label).toBeGreaterThanOrEqual(1);
        expect(converted.cols, label).toBeLessThanOrEqual(10);
        expect(converted.rows, label).toBeGreaterThanOrEqual(1);
        expect(converted.rows, label).toBeLessThanOrEqual(5);
        expect(converted.cols * converted.rows, label).toBeGreaterThanOrEqual(count);
      }
    }
  });

  it("열이 2·3·4면 그 열 수를 유지하고 행 수는 모두 들어가는 만큼이다", () => {
    expect(gridFromLegacy(codes(1), "2")).toMatchObject({ cols: 2, rows: 1 });
    expect(gridFromLegacy(codes(5), "2")).toMatchObject({ cols: 2, rows: 3 });
    expect(gridFromLegacy(codes(10), "2")).toMatchObject({ cols: 2, rows: 5 });
    expect(gridFromLegacy(codes(7), "3")).toMatchObject({ cols: 3, rows: 3 });
    expect(gridFromLegacy(codes(12), "3")).toMatchObject({ cols: 3, rows: 4 });
    expect(gridFromLegacy(codes(2), "4")).toMatchObject({ cols: 4, rows: 1 });
    expect(gridFromLegacy(codes(12), "4")).toMatchObject({ cols: 4, rows: 3 });
  });

  it("2열에서 행이 5를 넘는 11·12종목은 모두 들어가는 가장 작은 열 수(3열 4행)로 넓힌다", () => {
    expect(gridFromLegacy(codes(11), "2")).toMatchObject({ cols: 3, rows: 4 });
    expect(gridFromLegacy(codes(12), "2")).toMatchObject({ cols: 3, rows: 4 });
  });

  it("열이 자동이면 모두 들어가는 가장 작은 정사각에 가까운 배열이다", () => {
    const expected: Record<number, [number, number]> = {
      1: [1, 1],
      2: [2, 1],
      3: [2, 2],
      4: [2, 2],
      5: [3, 2],
      6: [3, 2],
      7: [3, 3],
      9: [3, 3],
      10: [4, 3],
      12: [4, 3],
    };
    for (const [count, [cols, rows]] of Object.entries(expected)) {
      expect(gridFromLegacy(codes(Number(count)), "auto"), `${count}종목`).toMatchObject({ cols, rows });
      expect(gridFromLegacy(codes(Number(count)), undefined), `${count}종목 열 없음`).toMatchObject({ cols, rows });
    }
  });

  it("옛 localStorage에서 온 잘못된 코드는 버리고 소문자는 대문자로 바꾼다", () => {
    const messy = ["005930", "IDX:001", " 00593a ", 7, "BAD", "000660"] as unknown as SymbolCode[];
    expect(gridFromLegacy(messy, "auto").cells.map((cell) => cell?.symbol)).toEqual(["005930", "00593A", "000660"]);
  });
});

describe("putSymbol", () => {
  it("빈 칸에 종목을 넣고 다른 칸은 그대로 둔다", () => {
    const next = putSymbol(grid(2, 2), 2, "005930");
    expect(next).toEqual({ cols: 2, rows: 2, cells: [null, null, { symbol: "005930" }] });
  });

  it("같은 종목을 여러 칸에 넣을 수 있다", () => {
    let next = putSymbol(grid(3, 1), 0, "005930");
    next = putSymbol(next, 1, "005930");
    expect(next.cells).toEqual([{ symbol: "005930" }, { symbol: "005930" }]);
  });

  it("찬 칸에 놓으면 그 칸의 종목만 바뀌고 거래소 인자가 없으면 그 칸의 거래소가 남는다", () => {
    const before = grid(2, 2, [{ symbol: "005930", venue: "nxt" }, { symbol: "000660" }]);
    const next = putSymbol(before, 0, "035420");
    expect(next.cells).toEqual([{ symbol: "035420", venue: "nxt" }, { symbol: "000660" }]);
    expect(before.cells[0]).toEqual({ symbol: "005930", venue: "nxt" });
  });

  it("거래소를 주면 그 거래소로, null을 주면 앱 전체 따름으로 정한다", () => {
    const before = grid(2, 2, [{ symbol: "005930", venue: "nxt" }]);
    expect(putSymbol(before, 0, "005930", "krx").cells).toEqual([{ symbol: "005930", venue: "krx" }]);
    expect(putSymbol(before, 0, "000660", null).cells).toEqual([{ symbol: "000660" }]);
    expect(putSymbol(grid(2, 2), 1, "000660", "combined").cells).toEqual([null, { symbol: "000660", venue: "combined" }]);
  });

  it("같은 종목·같은 거래소를 다시 넣으면 같은 배열을 돌려준다", () => {
    const before = grid(2, 2, [{ symbol: "005930", venue: "krx" }]);
    expect(putSymbol(before, 0, "005930")).toBe(before);
    expect(putSymbol(before, 0, "005930", "krx")).toBe(before);
  });

  it("보이는 칸 밖 번호, 음수, 정수가 아닌 번호, 주식이 아닌 코드는 받지 않는다", () => {
    const before = grid(2, 2, [{ symbol: "005930" }]);
    expect(putSymbol(before, 4, "000660")).toBe(before);
    expect(putSymbol(before, -1, "000660")).toBe(before);
    expect(putSymbol(before, 1.5, "000660")).toBe(before);
    expect(putSymbol(before, 1, "IDX:001")).toBe(before);
    expect(putSymbol(before, 1, "")).toBe(before);
  });

  it("끝의 빈 칸은 저장하지 않고 안쪽 빈 칸은 남긴다", () => {
    const next = putSymbol(grid(10, 5), 49, "005930");
    expect(next.cells).toHaveLength(50);
    expect(next.cells.slice(0, 49).every((cell) => cell === null)).toBe(true);
    expect(clearCell(next, 49).cells).toEqual([]);
  });
});

describe("clearCell · setCellVenue · clearGrid", () => {
  it("칸을 비워도 뒤 칸을 당기지 않는다", () => {
    const before = grid(3, 1, [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }]);
    expect(clearCell(before, 1).cells).toEqual([{ symbol: "005930" }, null, { symbol: "035420" }]);
  });

  it("칸을 비우면 그 칸의 거래소도 없어진다", () => {
    const before = grid(2, 1, [{ symbol: "005930", venue: "nxt" }, { symbol: "000660" }]);
    const cleared = clearCell(before, 0);
    expect(putSymbol(cleared, 0, "005930").cells).toEqual([{ symbol: "005930" }, { symbol: "000660" }]);
  });

  it("이미 빈 칸이나 범위 밖 번호를 비우면 같은 배열이다", () => {
    const before = grid(2, 2, [{ symbol: "005930" }]);
    expect(clearCell(before, 1)).toBe(before);
    expect(clearCell(before, 30)).toBe(before);
    expect(clearCell(before, -1)).toBe(before);
  });

  it("칸 거래소를 정하고 앱 전체 따름(null)으로 되돌린다", () => {
    const before = grid(2, 1, [{ symbol: "005930" }]);
    const nxt = setCellVenue(before, 0, "nxt");
    expect(nxt.cells).toEqual([{ symbol: "005930", venue: "nxt" }]);
    expect(setCellVenue(nxt, 0, null).cells).toEqual([{ symbol: "005930" }]);
  });

  it("빈 칸에는 거래소를 정할 수 없다", () => {
    const before = grid(2, 2, [{ symbol: "005930" }]);
    expect(setCellVenue(before, 1, "krx")).toBe(before);
    expect(setCellVenue(before, 3, "krx")).toBe(before);
  });

  it("모두 비우기는 배열 크기를 두고 칸만 비운다", () => {
    expect(clearGrid(grid(4, 3, [{ symbol: "005930" }, null, { symbol: "000660", venue: "krx" }]))).toEqual({ cols: 4, rows: 3, cells: [] });
    const empty = grid(4, 3);
    expect(clearGrid(empty)).toBe(empty);
  });
});

describe("resizeGrid · hiddenSymbolCount · revealHidden", () => {
  it("배열을 줄여도 칸은 지우지 않고 가려진 종목 수를 센다", () => {
    const full = grid(3, 2, [{ symbol: "005930" }, { symbol: "000660" }, null, { symbol: "035420" }, { symbol: "005380" }, { symbol: "012450" }]);
    const smaller = resizeGrid(full, 2, 1);
    expect(smaller.cells).toEqual(full.cells);
    expect(hiddenSymbolCount(smaller)).toBe(3);
    expect(hiddenSymbolCount(full)).toBe(0);
  });

  it("다시 늘리면 가려졌던 종목이 같은 칸 번호로 돌아온다", () => {
    const full = grid(3, 2, [{ symbol: "005930" }, null, null, { symbol: "000660", venue: "nxt" }]);
    const back = resizeGrid(resizeGrid(full, 1, 1), 3, 2);
    expect(back).toEqual(full);
    expect(hiddenSymbolCount(back)).toBe(0);
  });

  it("열과 행은 1~10, 1~5 안으로 맞추고 같은 크기면 같은 배열이다", () => {
    const base = grid(2, 2);
    expect(resizeGrid(base, 99, 99)).toMatchObject({ cols: 10, rows: 5 });
    expect(resizeGrid(base, 0, -3)).toMatchObject({ cols: 1, rows: 1 });
    expect(resizeGrid(base, 2, 2)).toBe(base);
  });

  it("가려진 칸이 있는 배열에서 새 칸은 보이는 첫 빈 칸에만 들어간다", () => {
    const shrunk = grid(1, 1, [{ symbol: "005930" }, { symbol: "000660" }]);
    expect(firstEmptyCell(shrunk)).toBeNull();
    expect(putSymbol(shrunk, 1, "035420")).toBe(shrunk);
  });

  it("revealHidden은 가려진 종목이 모두 보이는 가장 작은 배열로 늘린다", () => {
    const hiddenRow = grid(2, 1, [{ symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }]);
    expect(revealHidden(hiddenRow)).toMatchObject({ cols: 2, rows: 2 });
    const lastOfFifty = putSymbol(grid(10, 5), 49, "005930");
    const shrunk = resizeGrid(lastOfFifty, 2, 2);
    expect(revealHidden(shrunk)).toMatchObject({ cols: 10, rows: 5 });
    const tall = grid(2, 2, Array.from({ length: 11 }, (_, n) => ({ symbol: code(n) })));
    expect(revealHidden(tall)).toMatchObject({ cols: 3, rows: 4 });
  });

  it("가려진 칸이 없으면 revealHidden은 같은 배열이다", () => {
    const fits = grid(3, 2, [{ symbol: "005930" }]);
    expect(revealHidden(fits)).toBe(fits);
  });
});

describe("firstEmptyCell", () => {
  it("빈 배열은 0번, 앞 칸이 차면 그 다음 빈 칸이다", () => {
    expect(firstEmptyCell(grid(2, 2))).toBe(0);
    expect(firstEmptyCell(grid(2, 2, [{ symbol: "005930" }]))).toBe(1);
    expect(firstEmptyCell(grid(2, 2, [{ symbol: "005930" }, null, { symbol: "000660" }]))).toBe(1);
  });

  it("from부터 찾아 끝에서 처음으로 돌아간다", () => {
    const cells = [null, { symbol: "005930" }, { symbol: "000660" }, { symbol: "035420" }];
    expect(firstEmptyCell(grid(2, 2, cells), 2)).toBe(0);
    expect(firstEmptyCell(grid(2, 2, [{ symbol: "005930" }, null, { symbol: "000660" }]), 2)).toBe(3);
    expect(firstEmptyCell(grid(2, 2, [{ symbol: "005930" }, null, { symbol: "000660" }, { symbol: "035420" }]), 3)).toBe(1);
    expect(firstEmptyCell(grid(2, 2, cells), 4)).toBe(0);
  });

  it("보이는 칸이 모두 차면 from과 상관없이 null이다", () => {
    expect(firstEmptyCell(grid(2, 1, [{ symbol: "005930" }, { symbol: "000660" }]))).toBeNull();
    expect(firstEmptyCell(grid(2, 1, [{ symbol: "005930" }, { symbol: "000660" }]), 1)).toBeNull();
    expect(firstEmptyCell(grid(1, 1, [{ symbol: "005930" }, null, { symbol: "000660" }]))).toBeNull();
  });
});

describe("addSymbolToTapeMatrixFields · tapeMatrixAddNotice", () => {
  it("저장된 grid가 없으면 기본 2×2의 첫 칸에 넣는다", () => {
    const outcome = addSymbolToTapeMatrixFields({}, "005930");
    expect(outcome.result).toBe("added");
    expect(outcome.grid).toEqual({ cols: 2, rows: 2, cells: [{ symbol: "005930" }] });
  });

  it("같은 종목을 또 넣을 수 있다", () => {
    const first = addSymbolToTapeMatrixFields({}, "005930");
    const second = addSymbolToTapeMatrixFields({ grid: first.grid }, "005930");
    expect(second.result).toBe("added");
    expect(second.grid?.cells).toEqual([{ symbol: "005930" }, { symbol: "005930" }]);
  });

  it("빈 칸이 없으면 full이고 안내 문구가 나온다", () => {
    const outcome = addSymbolToTapeMatrixFields({ grid: grid(1, 1, [{ symbol: "005930" }]) }, "000660");
    expect(outcome).toEqual({ result: "full" });
    expect(tapeMatrixAddNotice("full")).toBe("빈 칸이 없습니다. 바꿀 칸에 직접 놓으세요");
    expect(tapeMatrixAddNotice("added")).toBeNull();
    expect(tapeMatrixAddNotice("invalid")).toBe("지수는 호가 미니 그리드에 넣을 수 없습니다");
  });

  it("주식 코드가 아니면 invalid이고 소문자는 대문자로 받는다", () => {
    expect(addSymbolToTapeMatrixFields({}, "IDX:001")).toEqual({ result: "invalid" });
    expect(addSymbolToTapeMatrixFields({}, "")).toEqual({ result: "invalid" });
    expect(addSymbolToTapeMatrixFields({}, " 00593a ").grid?.cells).toEqual([{ symbol: "00593A" }]);
  });
});

describe("patchTapeMatrixFields", () => {
  it("기본 표시 설정은 저장 필드에서 빠지고 명시한 기본 배열은 남는다", () => {
    const next = patchTapeMatrixFields({ grid: grid(3, 2, [{ symbol: "005930" }]) }, { grid: grid(2, 2, [null, null]), show: { ...DEFAULT_TAPE_MATRIX_SHOW } });
    expect(next).toEqual({ changed: true, grid: { cols: 2, rows: 2, cells: [] } });
  });

  it("칸을 모두 비워 2×2 빈 칸이 되어도 grid 필드를 남긴다", () => {
    const filled = { grid: grid(2, 2, [{ symbol: "005930" }, { symbol: "000660" }]) };
    const next = patchTapeMatrixFields(filled, { grid: clearGrid(filled.grid) });
    expect(next).toEqual({ changed: true, grid: { cols: 2, rows: 2, cells: [] } });
  });

  it("필드가 없는 창에 기본 배열을 명시하면 저장 필드가 생기고 아무것도 주지 않으면 필드가 없는 채로다", () => {
    expect(patchTapeMatrixFields({}, { grid: DEFAULT_TAPE_GRID })).toEqual({ changed: true, grid: { cols: 2, rows: 2, cells: [] } });
    expect(patchTapeMatrixFields({}, {})).toEqual({ changed: false });
  });

  it("바뀐 것이 없으면 changed가 false다", () => {
    const current = { grid: grid(3, 2, [{ symbol: "005930", venue: "krx" as const }]), show: { ...DEFAULT_TAPE_MATRIX_SHOW, bars: false } };
    expect(patchTapeMatrixFields(current, {}).changed).toBe(false);
    expect(patchTapeMatrixFields(current, { grid: grid(3, 2, [{ symbol: "005930", venue: "krx" }]) }).changed).toBe(false);
  });

  it("patch의 grid와 show만 바꾸고 나머지는 현재 값을 지킨다", () => {
    const current = { grid: grid(3, 2, [{ symbol: "005930" }]), show: { ...DEFAULT_TAPE_MATRIX_SHOW, vi: false } };
    const gridOnly = patchTapeMatrixFields(current, { grid: grid(4, 2, [{ symbol: "005930" }]) });
    expect(gridOnly).toEqual({ changed: true, grid: grid(4, 2, [{ symbol: "005930" }]), show: current.show });
    const showOnly = patchTapeMatrixFields(current, { show: { ...DEFAULT_TAPE_MATRIX_SHOW } });
    expect(showOnly).toEqual({ changed: true, grid: current.grid });
  });

  it("빈 칸과 중복 종목과 칸별 거래소를 그대로 둔다", () => {
    const cells = [{ symbol: "005930", venue: "nxt" as const }, null, { symbol: "005930" }];
    expect(patchTapeMatrixFields({}, { grid: grid(3, 1, cells) }).grid?.cells).toEqual(cells);
  });
});

describe("restoreTapeMatrixFields · hasStoredTapeMatrixFields", () => {
  it("옛 symbols·cols는 grid로 한 번 바뀌고 옛 필드는 남지 않는다", () => {
    const restored = restoreTapeMatrixFields({ symbols: ["005930", "000660"], cols: "2", depth: "10" });
    expect(restored).toEqual({ grid: { cols: 2, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] } });
  });

  it("종목 없는 옛 필드는 명시한 2×2 빈 칸 grid가 되고 필드가 아예 없는 창은 그대로 비어 있다", () => {
    const explicit = { grid: { cols: 2, rows: 2, cells: [] } };
    expect(restoreTapeMatrixFields({ symbols: [] })).toEqual(explicit);
    expect(restoreTapeMatrixFields({ cols: "3" })).toEqual(explicit);
    expect(restoreTapeMatrixFields({ depth: "5" })).toEqual(explicit);
    expect(restoreTapeMatrixFields({})).toEqual({});
  });

  it("명시해 저장한 기본 배열은 복원에서 없어지지 않는다", () => {
    expect(restoreTapeMatrixFields({ grid: { cols: 2, rows: 2, cells: [] } })).toEqual({ grid: { cols: 2, rows: 2, cells: [] } });
    expect(hasStoredTapeMatrixFields(restoreTapeMatrixFields({ grid: { cols: 2, rows: 2, cells: [] } }))).toBe(true);
  });

  it("grid가 있으면 옛 필드보다 grid를 따른다", () => {
    const restored = restoreTapeMatrixFields({ grid: grid(1, 1, [{ symbol: "000660" }]), symbols: ["005930"], cols: "4" });
    expect(restored).toEqual({ grid: grid(1, 1, [{ symbol: "000660" }]) });
  });

  it("grid의 잘못된 칸은 빈 칸으로, 범위를 벗어난 열·행은 기본값으로 바로잡는다", () => {
    const dirty = { cols: 20, rows: 0, cells: [{ symbol: "IDX:001" }, null, { symbol: "005930", venue: "bogus" }, { symbol: "000660", venue: "nxt" }] } as unknown as TapeGrid;
    expect(restoreTapeMatrixFields({ grid: dirty })).toEqual({ grid: { cols: 2, rows: 2, cells: [null, null, { symbol: "005930" }, { symbol: "000660", venue: "nxt" }] } });
  });

  it("50칸을 넘는 칸은 버린다", () => {
    const tooMany = grid(10, 5, Array.from({ length: 60 }, (_, n) => ({ symbol: code(n) })));
    expect(restoreTapeMatrixFields({ grid: tooMany }).grid?.cells).toHaveLength(50);
  });

  it("show는 기본값이면 빠지고 일부만 있으면 기본값으로 채운다", () => {
    expect(restoreTapeMatrixFields({ show: { ...DEFAULT_TAPE_MATRIX_SHOW } })).toEqual({});
    expect(restoreTapeMatrixFields({ show: { rate: false } as never })).toEqual({ show: { ...DEFAULT_TAPE_MATRIX_SHOW, rate: false } });
  });

  it("grid나 옛 필드 어느 하나라도 있으면 저장된 설정으로 본다", () => {
    expect(hasStoredTapeMatrixFields(undefined)).toBe(false);
    expect(hasStoredTapeMatrixFields({})).toBe(false);
    expect(hasStoredTapeMatrixFields({ grid: DEFAULT_TAPE_GRID })).toBe(true);
    expect(hasStoredTapeMatrixFields({ symbols: [] })).toBe(true);
    expect(hasStoredTapeMatrixFields({ cols: "auto" })).toBe(true);
    expect(hasStoredTapeMatrixFields({ depth: "fit" })).toBe(true);
    expect(hasStoredTapeMatrixFields({ show: { ...DEFAULT_TAPE_MATRIX_SHOW } })).toBe(true);
  });
});

describe("isTapeMatrixDraftFields", () => {
  const draft = (fields: Record<string, unknown>) => isTapeMatrixDraftFields({ id: "tm", link: null, kind: "tape_matrix", ...fields });

  it("필드가 없거나 옛 형식·grid 형식이 올바르면 받는다", () => {
    expect(draft({})).toBe(true);
    expect(draft({ symbols: ["005930"], cols: "auto", depth: "fit" })).toBe(true);
    expect(draft({ grid: { cols: 10, rows: 5, cells: [] } })).toBe(true);
    expect(draft({ grid: null, symbols: null })).toBe(true);
  });

  it("옛 형식은 종목 12개 초과·중복·잘못된 코드·모르는 열과 단수를 거부한다", () => {
    expect(draft({ symbols: codes(13) })).toBe(false);
    expect(draft({ symbols: ["005930", "005930"] })).toBe(false);
    expect(draft({ symbols: ["IDX:001"] })).toBe(false);
    expect(draft({ cols: "5" })).toBe(false);
    expect(draft({ depth: "20" })).toBe(false);
  });

  it("grid는 열·행 범위와 50칸 상한과 칸 모양을 검사하고 중복 종목은 받는다", () => {
    expect(draft({ grid: { cols: 3, rows: 2, cells: [{ symbol: "005930" }, { symbol: "005930" }, null] } })).toBe(true);
    expect(draft({ grid: { cols: 0, rows: 1, cells: [] } })).toBe(false);
    expect(draft({ grid: { cols: 11, rows: 1, cells: [] } })).toBe(false);
    expect(draft({ grid: { cols: 1, rows: 6, cells: [] } })).toBe(false);
    expect(draft({ grid: { cols: 10, rows: 5, cells: codes(51).map((symbol) => ({ symbol })) } })).toBe(false);
    expect(draft({ grid: { cols: 2, rows: 2, cells: [{ symbol: "BAD" }] } })).toBe(false);
    expect(draft({ grid: { cols: 2, rows: 2, cells: [{ symbol: "005930", venue: "x" }] } })).toBe(false);
    expect(draft({ grid: { cols: 2, rows: 2 } })).toBe(false);
    expect(draft({ grid: [] })).toBe(false);
  });
});

describe("옛 localStorage 키", () => {
  const stub = (initial: Record<string, string>) => {
    const store = new Map(Object.entries(initial));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    return store;
  };
  const id = windowId("tm-ls");

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("옛 {cols, symbols, show}를 읽고 키가 없거나 깨졌으면 null이다", () => {
    stub({ "vally:tape-matrix:tm-ls": JSON.stringify({ cols: "3", depth: "5", symbols: ["000660"], show: { rate: false } }) });
    expect(readLegacyTapeMatrixConfig(id)).toEqual({ cols: "3", symbols: ["000660"], show: { ...DEFAULT_TAPE_MATRIX_SHOW, rate: false } });
    expect(readLegacyTapeMatrixConfig(windowId("tm-missing"))).toBeNull();
    stub({ "vally:tape-matrix:tm-ls": "not-json" });
    expect(readLegacyTapeMatrixConfig(id)).toBeNull();
  });

  it("옛 값은 restoreTapeMatrixFields로 grid가 된다", () => {
    stub({ "vally:tape-matrix:tm-ls": JSON.stringify({ cols: "2", symbols: ["000660", "005930", "035420"] }) });
    const legacy = readLegacyTapeMatrixConfig(id);
    expect(legacy).not.toBeNull();
    expect(restoreTapeMatrixFields(legacy!)).toEqual({ grid: { cols: 2, rows: 2, cells: [{ symbol: "000660" }, { symbol: "005930" }, { symbol: "035420" }] } });
  });

  it("잘못된 열과 종목은 버리고 종목이 배열이 아니면 종목 없음으로 본다", () => {
    stub({ "vally:tape-matrix:tm-ls": JSON.stringify({ cols: "9", symbols: "005930" }) });
    expect(readLegacyTapeMatrixConfig(id)).toEqual({});
  });

  it("discard는 그 창의 키만 지운다", () => {
    const store = stub({ "vally:tape-matrix:tm-ls": "{}", "vally:tape-matrix:other": "{}" });
    discardLegacyTapeMatrixConfig(id);
    expect([...store.keys()]).toEqual(["vally:tape-matrix:other"]);
  });
});
