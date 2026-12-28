import { beforeEach, describe, expect, it, vi } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../chart/settings";
import { type WindowId, windowId } from "../layout/kinds";
import { DEFAULT_LAYOUT, linkedWindowSymbol, useLayoutStore, isWindowLocked } from "./layout";
import { useSelectionStore } from "./selection";
import { applySymbolDrop, canDropDraggedSymbol, isSymbolDropKind, readDraggedSymbol, symbolDropBadgeText, useSymbolDragStore } from "./symbolDrag";

function installMemoryStorage() {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
  });
}

describe("symbolDrag", () => {
  beforeEach(() => {
    installMemoryStorage();
    useSymbolDragStore.getState().end();
    useSelectionStore.getState().clearToasts();
    useLayoutStore.getState().load({
      ...DEFAULT_LAYOUT,
      windows: [
        { id: windowId("chart-a1"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("chart-a2"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("chart-b1"), link: "b", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("order-b"), link: "b", kind: "order", venue: "krx" },
        { id: windowId("book-b-pinned"), link: "b", kind: "book", symbol: "035420" },
        { id: windowId("chart-none"), link: null, kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("brokers-none"), link: null, kind: "brokers" },
        { id: windowId("watchlist"), link: "a", kind: "watchlist" },
        { id: windowId("themes"), link: null, kind: "themes" },
        { id: windowId("tape_matrix"), link: null, kind: "tape_matrix" },
      ],
    });
  });

  it("allows drops only on follows windows and tape_matrix", () => {
    expect(isSymbolDropKind("chart")).toBe(true);
    expect(isSymbolDropKind("book")).toBe(true);
    expect(isSymbolDropKind("order")).toBe(true);
    expect(isSymbolDropKind("brokers")).toBe(true);
    expect(isSymbolDropKind("trades")).toBe(true);
    expect(isSymbolDropKind("program")).toBe(true);
    expect(isSymbolDropKind("premarket")).toBe(true);
    expect(isSymbolDropKind("tape_matrix")).toBe(true);
    expect(isSymbolDropKind("watchlist")).toBe(false);
    expect(isSymbolDropKind("themes")).toBe(false);
    expect(isSymbolDropKind("screener")).toBe(false);
  });

  it("updates all charts in the same link group without detaching", () => {
    const res = useLayoutStore.getState().dropSymbolOnWindow(windowId("chart-a1"), { code: "000660", name: "SK하이닉스" });
    expect(res.changed).toEqual([windowId("chart-a1"), windowId("chart-a2")]);
    const windows = useLayoutStore.getState().layout.windows;
    const c1 = windows.find((w) => w.id === windowId("chart-a1"));
    const c2 = windows.find((w) => w.id === windowId("chart-a2"));
    expect(c1 && c1.kind === "chart" ? { symbol: c1.symbol, link: c1.link } : null).toEqual({ symbol: "000660", link: "a" });
    expect(c2 && c2.kind === "chart" ? { symbol: c2.symbol, link: c2.link } : null).toEqual({ symbol: "000660", link: "a" });
  });

  it("updates the whole link group when dropping on an unpinned linked auxiliary window without auto-pinning", () => {
    useLayoutStore.getState().dropSymbolOnWindow(windowId("order-b"), { code: "000660", name: "SK하이닉스" });
    const { layout, groupSymbols } = useLayoutStore.getState();
    const chartB = layout.windows.find((w) => w.id === windowId("chart-b1"));
    const orderB = layout.windows.find((w) => w.id === windowId("order-b"));
    expect(chartB && chartB.kind === "chart" ? chartB.symbol : null).toBe("000660");
    expect(orderB && orderB.kind === "order" ? orderB.symbol : null).toBeUndefined();
    expect(linkedWindowSymbol(layout, windowId("order-b"), windowId("chart-a1"), groupSymbols)).toBe("000660");
    expect(linkedWindowSymbol(layout, windowId("book-b-pinned"), windowId("chart-a1"), groupSymbols)).toBe("035420");
  });

  it("changes only the pinned window when a symbol is dropped on it and keeps it pinned", () => {
    const res = useLayoutStore.getState().dropSymbolOnWindow(windowId("book-b-pinned"), { code: "000660", name: "SK하이닉스" });
    expect(res).toEqual({ changed: [windowId("book-b-pinned")], notice: null });
    const { layout, lockedWindows } = useLayoutStore.getState();
    const chartB = layout.windows.find((w) => w.id === windowId("chart-b1"));
    const bookPinned = layout.windows.find((w) => w.id === windowId("book-b-pinned"));
    expect(chartB && chartB.kind === "chart" ? chartB.symbol : null).toBe("005930");
    expect(bookPinned && bookPinned.kind === "book" ? bookPinned.symbol : null).toBe("000660");
    expect(bookPinned && isWindowLocked(bookPinned, lockedWindows)).toBe(true);
  });

  it("updates only the target window when ungrouped", () => {
    useLayoutStore.getState().dropSymbolOnWindow(windowId("chart-none"), { code: "000660", name: "SK하이닉스" });
    useLayoutStore.getState().dropSymbolOnWindow(windowId("brokers-none"), { code: "035420", name: "NAVER" });
    const windows = useLayoutStore.getState().layout.windows;
    const chartNone = windows.find((w) => w.id === windowId("chart-none"));
    const brokersNone = windows.find((w) => w.id === windowId("brokers-none"));
    expect(chartNone && chartNone.kind === "chart" ? { symbol: chartNone.symbol, link: chartNone.link } : null).toEqual({ symbol: "000660", link: null });
    expect(brokersNone && brokersNone.kind === "brokers" ? { symbol: brokersNone.symbol, link: brokersNone.link } : null).toEqual({ symbol: "035420", link: null });
  });

  const tapeCells = (id: WindowId) => {
    const win = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
    return win && win.kind === "tape_matrix" ? (win.grid?.cells ?? []) : null;
  };

  it("puts a symbol into the first empty cell of tape_matrix and allows the same symbol twice", () => {
    const id = windowId("tape_matrix");
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "005380")).toBe("added");
    expect(tapeCells(id)).toEqual([{ symbol: "005380" }]);
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "005380")).toBe("added");
    expect(tapeCells(id)).toEqual([{ symbol: "005380" }, { symbol: "005380" }]);
  });

  it("fills a hole left by a cleared cell before the cells after it", () => {
    const id = windowId("tape_matrix");
    useLayoutStore.getState().setWindowTapeMatrix(id, { grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }, null, { symbol: "000660" }] } });
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "035420")).toBe("added");
    expect(tapeCells(id)).toEqual([{ symbol: "005930" }, { symbol: "035420" }, { symbol: "000660" }]);
  });

  it("reports full when every visible cell is taken and invalid for a non-stock code", () => {
    const id = windowId("tape_matrix");
    for (const code of ["005930", "000660", "035420", "005380"] as const) {
      expect(useLayoutStore.getState().addTapeMatrixSymbol(id, code)).toBe("added");
    }
    const before = tapeCells(id);
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "012450")).toBe("full");
    expect(useLayoutStore.getState().addTapeMatrixSymbol(id, "IDX:001")).toBe("invalid");
    expect(tapeCells(id)).toEqual(before);
    expect(before).toHaveLength(4);
  });

  it("applies tape_matrix drop through applySymbolDrop into the first empty cell", () => {
    const id = windowId("tape_matrix");
    applySymbolDrop(id, "tape_matrix", { code: "012450", name: "한화에어로스페이스", sourceWindow: windowId("watchlist") }, "panel");
    expect(tapeCells(id)).toEqual([{ symbol: "012450" }]);
    expect(useSelectionStore.getState().toast).toBeNull();
  });

  it("tells the user there is no empty cell and to drop on a cell to replace it", () => {
    const id = windowId("tape_matrix");
    useLayoutStore.getState().setWindowTapeMatrix(id, { grid: { cols: 1, rows: 1, cells: [{ symbol: "005930" }] } });
    applySymbolDrop(id, "tape_matrix", { code: "012450", name: "한화에어로스페이스", sourceWindow: windowId("watchlist") }, "tab");
    expect(tapeCells(id)).toEqual([{ symbol: "005930" }]);
    expect(useSelectionStore.getState().toast?.text).toBe("빈 칸이 없습니다. 바꿀 칸에 직접 놓으세요");
  });

  it.each(["panel", "tab"] as const)("tells the user an index cannot go into the tape matrix when dropped on its %s", (surface) => {
    const id = windowId("tape_matrix");
    applySymbolDrop(id, "tape_matrix", { code: "IDX:001", name: "코스피", sourceWindow: windowId("watchlist") }, surface);
    expect(tapeCells(id)).toEqual([]);
    expect(useSelectionStore.getState().toast?.text).toBe("지수는 호가 미니 그리드에 넣을 수 없습니다");
  });

  it("keeps the venue of a dragged cell when the drop lands in the first empty cell", () => {
    const id = windowId("tape_matrix");
    applySymbolDrop(id, "tape_matrix", { code: "012450", name: "한화에어로스페이스", sourceWindow: windowId("chart-a1"), cell: { index: 3, venue: "nxt" } }, "panel");
    expect(tapeCells(id)).toEqual([{ symbol: "012450", venue: "nxt" }]);
  });

  it("does not give a watchlist row a venue", () => {
    const id = windowId("tape_matrix");
    applySymbolDrop(id, "tape_matrix", { code: "012450", name: "한화에어로스페이스", sourceWindow: windowId("watchlist") }, "panel");
    expect(tapeCells(id)).toEqual([{ symbol: "012450" }]);
  });

  it("reads the cell of a dragged payload from the drag data and drops a malformed cell", () => {
    const dataWith = (cell: unknown) => ({ getData: () => JSON.stringify({ code: "005930", name: "삼성전자", sourceWindow: "tape_matrix", cell }), types: ["application/x-vally-symbol"] }) as unknown as DataTransfer;
    expect(readDraggedSymbol(dataWith({ index: 2, venue: "krx" }))?.cell).toEqual({ index: 2, venue: "krx" });
    expect(readDraggedSymbol(dataWith({ index: 2 }))?.cell).toEqual({ index: 2 });
    expect(readDraggedSymbol(dataWith({ index: 2, venue: "otc" }))?.cell).toEqual({ index: 2 });
    expect(readDraggedSymbol(dataWith({ index: -1 }))?.cell).toBeUndefined();
    expect(readDraggedSymbol(dataWith("x"))?.cell).toBeUndefined();
  });

  it("blocks the frame from applying a drag that started in the same window so the cell handles it", () => {
    const id = windowId("tape_matrix");
    useSymbolDragStore.getState().start({ code: "005930", name: "삼성전자", sourceWindow: id, cell: { index: 0 } });
    expect(canDropDraggedSymbol(null, id)).toBe(false);
    expect(canDropDraggedSymbol(null, windowId("chart-a1"))).toBe(true);
  });

  it("names the first empty cell in the drop badge of a tape matrix", () => {
    expect(symbolDropBadgeText("tape_matrix", { code: "005930", name: "삼성전자", sourceWindow: null })).toBe("미니 그리드 첫 빈 칸에 삼성전자(005930) 추가");
  });

  it("tells the user in the drop badge that a tape matrix does not take an index", () => {
    expect(symbolDropBadgeText("tape_matrix", { code: "IDX:001", name: "코스피", sourceWindow: null })).toBe("지수는 호가 미니 그리드에 넣을 수 없습니다");
  });

  it("updates a chartless link group through sendSymbol and linkedWindowSymbol", () => {
    useLayoutStore.getState().load({
      ...DEFAULT_LAYOUT,
      windows: [
        { id: windowId("chart-a1"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("book-c1"), link: "c", kind: "book" },
        { id: windowId("brokers-c1"), link: "c", kind: "brokers" },
        { id: windowId("themes-c"), link: "c", kind: "themes" },
      ],
    });
    const res = useLayoutStore.getState().sendSymbol(windowId("themes-c"), windowId("chart-a1"), { code: "000660", name: "SK하이닉스" });
    expect(res.changed).toEqual([windowId("book-c1"), windowId("brokers-c1")]);
    const state = useLayoutStore.getState();
    expect(linkedWindowSymbol(state.layout, windowId("book-c1"), windowId("chart-a1"), state.groupSymbols)).toBe("000660");
    expect(linkedWindowSymbol(state.layout, windowId("brokers-c1"), windowId("chart-a1"), state.groupSymbols)).toBe("000660");
  });

  it("keeps manually locked charts out of group changes, takes a dropped symbol alone, and rejoins on unlock", () => {
    useLayoutStore.getState().toggleWindowLock(windowId("chart-a2"), windowId("chart-a1"));
    useLayoutStore.getState().sendSymbolToLink("a", windowId("chart-a1"), { code: "000660", name: "SK하이닉스" });
    const afterGroup = useLayoutStore.getState().layout.windows;
    const c1 = afterGroup.find((w) => w.id === windowId("chart-a1"));
    const c2 = afterGroup.find((w) => w.id === windowId("chart-a2"));
    expect(c1 && c1.kind === "chart" ? c1.symbol : null).toBe("000660");
    expect(c2 && c2.kind === "chart" ? c2.symbol : null).toBe("005930");

    const dropRes = useLayoutStore.getState().dropSymbolOnWindow(windowId("chart-a2"), { code: "035420", name: "NAVER" });
    expect(dropRes).toEqual({ changed: [windowId("chart-a2")], notice: null });
    const { layout: dropped, lockedWindows } = useLayoutStore.getState();
    const symbolOf = (id: string) => dropped.windows.flatMap((w) => (w.id === windowId(id) && w.kind === "chart" ? [w.symbol] : []));
    expect(symbolOf("chart-a2")).toEqual(["035420"]);
    expect(symbolOf("chart-a1")).toEqual(["000660"]);
    expect(lockedWindows).toContain(windowId("chart-a2"));

    useLayoutStore.getState().toggleWindowLock(windowId("chart-a2"), windowId("chart-a1"));
    const afterUnlock = useLayoutStore.getState().layout.windows.find((w) => w.id === windowId("chart-a2"));
    expect(afterUnlock && afterUnlock.kind === "chart" ? afterUnlock.symbol : null).toBe("000660");
  });
});
