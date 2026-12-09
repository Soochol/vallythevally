import { beforeEach, describe, expect, it, vi } from "vitest";
import { windowId } from "../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";
import { applySymbolDrop, useSymbolDragStore, type SymbolDragPayload } from "./symbolDrag";
import {
  applyTapeMatrixCellDrop,
  planTapeMatrixDrop,
  sameTapeMatrixDropCell,
  tapeMatrixCellFromTarget,
  tapeMatrixDropHint,
  tapeMatrixDropNotice,
} from "./tapeMatrixDrop";

function installMemoryStorage() {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
  });
}

const GRID = windowId("tape_matrix");
const SAMSUNG = "005930";
const HYNIX = "000660";
const NAVER = "035420";
const HANWHA = "042660";
const NAMES: Record<string, string> = { [SAMSUNG]: "삼성전자", [HYNIX]: "SK하이닉스", [NAVER]: "NAVER", [HANWHA]: "한화오션" };
const nameOf = (code: string) => NAMES[code];

function gridSymbols(): readonly string[] | null {
  const win = useLayoutStore.getState().layout.windows.find((w) => w.id === GRID);
  return win && win.kind === "tape_matrix" ? (win.symbols ?? null) : null;
}

describe("planTapeMatrixDrop", () => {
  const symbols = [SAMSUNG, HYNIX, NAVER];

  it("replaces the symbol of the cell under the pointer", () => {
    expect(planTapeMatrixDrop(symbols, 1, HANWHA)).toEqual({
      kind: "replace",
      index: 1,
      replaced: HYNIX,
      next: [SAMSUNG, HANWHA, NAVER],
    });
  });

  it("swaps two cells when the dropped symbol is already in the grid", () => {
    expect(planTapeMatrixDrop(symbols, 0, NAVER)).toEqual({
      kind: "swap",
      index: 0,
      otherIndex: 2,
      replaced: SAMSUNG,
      next: [NAVER, HYNIX, SAMSUNG],
    });
  });

  it("does nothing when dropped on the cell that already holds the symbol", () => {
    expect(planTapeMatrixDrop(symbols, 2, NAVER)).toEqual({ kind: "ignore" });
  });

  it("adds at the end when there is no cell, the index is past the end, or the code is new", () => {
    const expected = { kind: "add", next: [...symbols, HANWHA] };
    expect(planTapeMatrixDrop(symbols, null, HANWHA)).toEqual(expected);
    expect(planTapeMatrixDrop(symbols, 3, HANWHA)).toEqual(expected);
    expect(planTapeMatrixDrop(symbols, 99, HANWHA)).toEqual(expected);
  });

  it("reports duplicates on empty targets as before", () => {
    expect(planTapeMatrixDrop(symbols, null, HYNIX)).toEqual({ kind: "duplicate" });
  });

  it("reports a full grid when adding to an empty target", () => {
    const full = Array.from({ length: 12 }, (_, i) => String(100000 + i));
    expect(planTapeMatrixDrop(full, null, HANWHA)).toEqual({ kind: "full" });
    expect(planTapeMatrixDrop(full, 3, HANWHA).kind).toBe("replace");
  });

  it("ignores codes that are not stock codes", () => {
    expect(planTapeMatrixDrop(symbols, 0, "KOSPI")).toEqual({ kind: "ignore" });
  });

  it("describes each plan in plain words without a vendor name", () => {
    const dropped = { code: HANWHA, name: "한화오션" };
    expect(tapeMatrixDropHint(planTapeMatrixDrop(symbols, 1, HANWHA), dropped, nameOf)).toBe("SK하이닉스 칸을 한화오션(으)로 바꾸기");
    expect(tapeMatrixDropHint(planTapeMatrixDrop(symbols, 0, NAVER), { code: NAVER, name: "NAVER" }, nameOf)).toBe("삼성전자 칸과 자리 바꾸기");
    expect(tapeMatrixDropHint(planTapeMatrixDrop(symbols, null, HANWHA), dropped, nameOf)).toBe("빈 칸에 한화오션 더하기");
    expect(tapeMatrixDropHint(planTapeMatrixDrop(symbols, 2, NAVER), { code: NAVER, name: "NAVER" }, nameOf)).toBeNull();
    expect(tapeMatrixDropNotice(planTapeMatrixDrop(symbols, 1, HANWHA), dropped, nameOf)).toBe("SK하이닉스 → 한화오션");
    expect(tapeMatrixDropNotice(planTapeMatrixDrop(symbols, 0, NAVER), { code: NAVER, name: "NAVER" }, nameOf)).toBe("삼성전자 ↔ NAVER 자리 바꿈");
    expect(tapeMatrixDropNotice(planTapeMatrixDrop(symbols, null, HANWHA), dropped, nameOf)).toBeNull();
    expect(tapeMatrixDropNotice(planTapeMatrixDrop(symbols, null, HYNIX), { code: HYNIX, name: "SK하이닉스" })).toContain("이미");
    expect(tapeMatrixDropHint(planTapeMatrixDrop(symbols, 1, HANWHA), dropped)).toBe("000660 칸을 한화오션(으)로 바꾸기");
  });
});

describe("applyTapeMatrixCellDrop", () => {
  beforeEach(() => {
    installMemoryStorage();
    useSymbolDragStore.getState().end();
    useSelectionStore.getState().clearToasts();
    useLayoutStore.getState().load({
      ...DEFAULT_LAYOUT,
      windows: [{ id: GRID, link: null, kind: "tape_matrix", symbols: [SAMSUNG, HYNIX, NAVER] }],
    });
  });

  it("replaces a cell, shows a notice and restores the previous symbols with undo", () => {
    const plan = applyTapeMatrixCellDrop(GRID, { code: HANWHA, name: "한화오션" }, 1, nameOf);
    expect(plan.kind).toBe("replace");
    expect(gridSymbols()).toEqual([SAMSUNG, HANWHA, NAVER]);
    const toast = useSelectionStore.getState().toast;
    expect(toast?.text).toBe("SK하이닉스 → 한화오션");
    expect(toast?.undo?.available()).toBe(true);
    toast?.undo?.run();
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER]);
  });

  it("swaps cells with an undoable notice", () => {
    applyTapeMatrixCellDrop(GRID, { code: NAVER, name: "NAVER" }, 0, nameOf);
    expect(gridSymbols()).toEqual([NAVER, HYNIX, SAMSUNG]);
    useSelectionStore.getState().toast?.undo?.run();
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER]);
  });

  it("turns the undo off once the layout changed afterwards", () => {
    applyTapeMatrixCellDrop(GRID, { code: HANWHA, name: "한화오션" }, 1, nameOf);
    const undo = useSelectionStore.getState().toast?.undo;
    useLayoutStore.getState().setWindowTapeMatrix(GRID, { symbols: [HANWHA] });
    expect(undo?.available()).toBe(false);
    undo?.run();
    expect(gridSymbols()).toEqual([HANWHA]);
  });

  it("adds at the end without a notice when there is no cell", () => {
    applyTapeMatrixCellDrop(GRID, { code: HANWHA, name: "한화오션" }, null);
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER, HANWHA]);
    expect(useSelectionStore.getState().toast).toBeNull();
  });

  it("leaves the grid alone when dropped on the same cell", () => {
    applyTapeMatrixCellDrop(GRID, { code: HYNIX, name: "SK하이닉스" }, 1);
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER]);
    expect(useSelectionStore.getState().toast).toBeNull();
  });
});

describe("applySymbolDrop on a tape_matrix", () => {
  const payload: SymbolDragPayload = { code: HANWHA, name: "한화오션", sourceWindow: windowId("watchlist") };

  beforeEach(() => {
    installMemoryStorage();
    useSymbolDragStore.getState().end();
    useSelectionStore.getState().clearToasts();
    useLayoutStore.getState().load({
      ...DEFAULT_LAYOUT,
      windows: [{ id: GRID, link: null, kind: "tape_matrix", symbols: [SAMSUNG, HYNIX, NAVER] }],
    });
  });

  it("adds at the end while no cell is targeted", () => {
    useSymbolDragStore.getState().start(payload);
    applySymbolDrop(GRID, "tape_matrix", payload, "panel");
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER, HANWHA]);
    expect(useSelectionStore.getState().toast).toBeNull();
    expect(useSymbolDragStore.getState().payload).toBeNull();
  });

  it("replaces the targeted cell on a panel drop", () => {
    useSymbolDragStore.getState().start(payload);
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 2 });
    applySymbolDrop(GRID, "tape_matrix", payload, "panel", nameOf);
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, HANWHA]);
    expect(useSelectionStore.getState().toast?.text).toBe("NAVER → 한화오션");
    expect(useSymbolDragStore.getState().cell).toBeNull();
  });

  it("ignores the targeted cell on a tab drop", () => {
    useSymbolDragStore.getState().start(payload);
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 0 });
    applySymbolDrop(GRID, "tape_matrix", payload, "tab");
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER, HANWHA]);
  });

  it("ignores a cell that belongs to another window", () => {
    useSymbolDragStore.getState().start(payload);
    useSymbolDragStore.getState().setCell({ windowId: windowId("other_grid"), index: 0 });
    applySymbolDrop(GRID, "tape_matrix", payload, "panel");
    expect(gridSymbols()).toEqual([SAMSUNG, HYNIX, NAVER, HANWHA]);
  });
});

describe("symbol drag store cell", () => {
  const payload: SymbolDragPayload = { code: HANWHA, name: "한화오션", sourceWindow: windowId("watchlist") };

  beforeEach(() => {
    useSymbolDragStore.getState().end();
  });

  it("only keeps a cell while a drag is active and clears it with the drag", () => {
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 1 });
    expect(useSymbolDragStore.getState().cell).toBeNull();
    useSymbolDragStore.getState().start(payload);
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 1 });
    expect(useSymbolDragStore.getState().cell).toEqual({ windowId: GRID, index: 1 });
    useSymbolDragStore.getState().end();
    expect(useSymbolDragStore.getState().cell).toBeNull();
  });

  it("keeps the same cell object for an unchanged cell", () => {
    useSymbolDragStore.getState().start(payload);
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 1 });
    const first = useSymbolDragStore.getState().cell;
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 1 });
    expect(useSymbolDragStore.getState().cell).toBe(first);
    expect(sameTapeMatrixDropCell(first, { windowId: GRID, index: 2 })).toBe(false);
  });

  it("drops the cell when the target moves to another window or leaves", () => {
    useSymbolDragStore.getState().start(payload);
    useSymbolDragStore.getState().setCell({ windowId: GRID, index: 1 });
    useSymbolDragStore.getState().setTarget({ windowId: GRID, kind: "tape_matrix", surface: "panel" });
    expect(useSymbolDragStore.getState().cell).not.toBeNull();
    useSymbolDragStore.getState().setTarget({ windowId: windowId("chart-a1"), kind: "chart", surface: "panel" });
    expect(useSymbolDragStore.getState().cell).toBeNull();
  });

  it("finds nothing outside the DOM", () => {
    expect(tapeMatrixCellFromTarget(null)).toBeNull();
  });
});
