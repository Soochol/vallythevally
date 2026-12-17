// @vitest-environment happy-dom
import { act, createEvent, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import type { WatchGrid } from "../../layout/windows/watchGrid";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSymbolDragStore } from "../../stores/symbolDrag";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { searchAtEnd } from "./memoActions";
import { WatchPanel } from "./Watchlist";

const WINDOW = windowId("watchlist");

function seed(grid: WatchGrid | null) {
  useLayoutStore.getState().setWindowWatchGrid(WINDOW, grid);
  useWatchlistStore.getState().load([{
    id: "L",
    name: "기본",
    symbols: ["005930", "000660", "086520", "035420"],
    groups: [
      { id: "chip", name: "반도체", symbols: ["005930", "000660"] },
      { id: "cell", name: "2차전지", symbols: ["086520"] },
      { id: "net", name: "인터넷", symbols: ["035420"] },
    ],
  }], 10);
  useUiStore.setState((s) => ({ ...s, prefs: { ...DEFAULT_UI_PREFS, collapsedWatchGroups: [] } }));
}

function makeTransfer() {
  const data = new Map<string, string>();
  return {
    get types() { return [...data.keys()]; },
    dropEffect: "none",
    effectAllowed: "all",
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => { data.set(type, value); },
    setDragImage: vi.fn(),
  };
}

const cellAt = (index: number): HTMLElement => document.querySelector<HTMLElement>(`[data-watch-cell="${index}"]`)!;
const groupsByCell = (): string[][] =>
  [...document.querySelectorAll("[data-watch-cell]")].map((cell) =>
    [...cell.querySelectorAll<HTMLElement>("[data-watch-group]")].map((group) => group.dataset.watchGroup!));
const symbolsOf = (groupId: string) => useWatchlistStore.getState().lists[0]!.groups.find((g) => g.id === groupId)?.symbols;
const memo = (name: string): HTMLElement => screen.getByRole("button", { name: `메모 ${name}` });
const memoRow = (name: string): HTMLElement => memo(name).parentElement!;
const memosByCell = (): string[][] =>
  [...document.querySelectorAll("[data-watch-cell]")].map((cell) => [...cell.querySelectorAll<HTMLElement>("li[data-code], [data-memo]")].map((line) => line.closest<HTMLElement>("li[data-code]")?.dataset.code ?? line.getAttribute("aria-label")!));
const undoLast = () => act(() => { useSelectionStore.getState().toast!.undo!.run(); });

function dragTo(source: HTMLElement, target: HTMLElement, patch: { ctrlKey?: boolean; shiftKey?: boolean; clientY?: number } = {}) {
  const dataTransfer = makeTransfer();
  fireEvent.dragStart(source, { dataTransfer });
  for (const make of [createEvent.dragOver, createEvent.drop]) {
    const event = make(target, { dataTransfer });
    for (const [prop, value] of Object.entries(patch)) Object.defineProperty(event, prop, { value });
    fireEvent(target, event);
  }
  fireEvent.dragEnd(source, { dataTransfer });
}

beforeEach(() => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) =>
    String(input).startsWith("/api/quotes") ? Response.json([]) : Response.json({})));
  useSymbolDragStore.getState().end();
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
});

resetDomAfterEach();

test("한 칸에서 배열을 2 × 2로 늘리면 그룹은 첫 칸에 남고 새 칸은 빈다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  expect(groupsByCell()).toEqual([["chip", "cell", "net"]]);

  fireEvent.click(screen.getByRole("button", { name: "배열 1열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(groupsByCell()).toEqual([["chip", "cell", "net"], [], [], []]);
});

test("배열을 줄이면 사라진 칸의 그룹이 가려졌다가 늘리면 다시 보인다", () => {
  seed({ cols: 2, rows: 2, cells: [["chip"], ["cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 2행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x1"));
  expect(groupsByCell()).toEqual([["chip"], ["cell"]]);

  expect(screen.queryByRole("button", { name: /가려진/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-2x2"));
  expect(groupsByCell()).toEqual([["chip"], ["cell"], ["net"], []]);
});

test("메모 메뉴로 이 창에서 숨기면 자리와 종목은 남고, 되돌리거나 배열을 늘리면 다시 보인다", () => {
  const grid: WatchGrid = { cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] };
  seed(grid);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const hideCell = () => {
    fireEvent.contextMenu(memo("2차전지"));
    fireEvent.click(screen.getByRole("menuitem", { name: "이 창에서 숨기기" }));
  };
  hideCell();
  expect(groupsByCell()).toEqual([["chip"], ["net"]]);
  expect(symbolsOf("cell")).toEqual(["086520"]);
  expect(screen.getByText("3종목")).toBeTruthy();
  act(() => { useSelectionStore.getState().toast!.undo!.run(); });
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"]]);

  hideCell();
  fireEvent.click(screen.getByRole("button", { name: "배열 2열 1행" }));
  fireEvent.click(screen.getByTestId("watch-array-3x1"));
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"], []]);
});

test("보이는 그룹이 하나면 숨길 수 없다", () => {
  seed({ cols: 1, rows: 1, cells: [], hidden: ["cell", "net"] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("반도체"));
  expect(screen.getByRole("menuitem", { name: "이 창에서 숨기기" }).hasAttribute("disabled")).toBe(true);
});

test("종목을 다른 칸의 빈 바닥에 놓으면 그 칸의 마지막 그룹으로 복사하고 되돌리기를 내놓는다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const row = cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!;
  dragTo(row, cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);

  expect(symbolsOf("chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("net")).toEqual(["035420", "005930"]);
  expect(useSelectionStore.getState().toast?.text).toMatch(/^복사했습니다: .+ → 인터넷$/);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("Shift를 누른 채 다른 칸의 메모에 놓으면 그 아래 맨 위로 옮긴다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, memoRow("2차전지"), { shiftKey: true });
  expect(symbolsOf("chip")).toEqual(["000660"]);
  expect(symbolsOf("cell")).toEqual(["005930", "086520"]);
});

test.each([
  ["그냥 놓으면 옮기고", {}, ["000660"]],
  ["Ctrl을 누르면 복사한다", { ctrlKey: true }, ["005930", "000660"]],
])("같은 칸의 다른 그룹에 %s", (_, keys, left) => {
  seed({ cols: 2, rows: 1, cells: [["chip", "cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, memoRow("2차전지"), keys);
  expect(symbolsOf("chip")).toEqual(left);
  expect(symbolsOf("cell")).toEqual(["005930", "086520"]);
});

test("끄는 동안 놓을 곳에서 할 일을 알리고, 놓을 수 없는 곳은 까닭을 알린다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip", "cell"], ["net"]] });
  act(() => { useWatchlistStore.getState().put("L", "005930", "net", null); });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const source = cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!;
  const verbOver = (from: HTMLElement, target: HTMLElement) => {
    const dataTransfer = makeTransfer();
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    const { verb } = useSymbolDragStore.getState();
    fireEvent.dragEnd(from, { dataTransfer });
    return verb;
  };
  const first = cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!;
  expect(verbOver(source, first)).toBe("순서 바꾸기");
  expect(verbOver(source, source)).toBeNull();
  expect(verbOver(source, memoRow("2차전지"))).toBe("2차전지로 옮김");
  expect(verbOver(source, memoRow("인터넷"))).toBe("인터넷에 복사");
  expect(verbOver(first, memoRow("인터넷"))).toBe("인터넷에 이미 있음");
  expect(useSymbolDragStore.getState().verb).toBeNull();
});

test.each([
  ["그냥 놓으면 그 칸에 복사한다", {}, ["005930", "000660"]],
  ["Shift를 누르면 그 칸으로 옮긴다", { shiftKey: true }, ["000660"]],
])("종목을 빈 칸에 %s", (_, keys, left) => {
  seed({ cols: 3, rows: 1, cells: [["chip"], [], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(cellAt(0).querySelector<HTMLElement>('li[data-code="005930"]')!, cellAt(1).querySelector<HTMLElement>(".watch-cell-empty")!, keys);
  const created = useWatchlistStore.getState().lists[0]!.groups.at(-1)!;
  expect(symbolsOf("chip")).toEqual(left);
  expect(created).toMatchObject({ name: "", symbols: ["005930"] });
  expect(memosByCell()[1]).toEqual(["005930"]);
});

test("메모를 다른 칸에 끌어 놓으면 아래 종목과 함께 그 칸으로 가고 목록의 그룹 순서는 그대로이며 되돌릴 수 있다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(memoRow("반도체"), cellAt(1).querySelector<HTMLElement>("[data-watch-cell-tail]")!);
  expect(groupsByCell()).toEqual([[], ["cell", "net", "chip"]]);
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.id)).toEqual(["chip", "cell", "net"]);
  expect(useSelectionStore.getState().toast?.text).toBe("옮겼습니다: 반도체 → 칸 2");
  undoLast();
  expect(groupsByCell()).toEqual([["chip"], ["cell", "net"]]);
});

test("메모를 끄는 동안에는 종목 놓기로 읽지 않는다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(memoRow("인터넷"), cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!, { clientY: 1 });
  expect(groupsByCell()[0]).toContain("net");
  expect(symbolsOf("chip")).toEqual(["005930", "000660"]);
  expect(symbolsOf("net")).toEqual(["035420"]);
});

test("메모 메뉴의 칸 지도로 옮기면 초점이 옮긴 메모로 가고, Alt+↑은 메모를 한 줄씩 올린다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("반도체"));
  expect(screen.getByRole("button", { name: "칸 1" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "칸 2" }));
  expect(memosByCell()).toEqual([[], ["메모 2차전지", "086520", "메모 인터넷", "035420", "메모 반도체", "005930", "000660"]]);
  expect(document.activeElement).toBe(memo("반도체"));

  fireEvent.keyDown(memo("반도체"), { key: "ArrowUp", altKey: true });
  expect(memosByCell()[1]).toEqual(["메모 2차전지", "086520", "메모 인터넷", "메모 반도체", "035420", "005930", "000660"]);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("메모를 같은 칸의 줄 위에 놓으면 메모 줄만 옮겨지고 종목 순서는 그대로다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  dragTo(memoRow("2차전지"), cellAt(0).querySelector<HTMLElement>('li[data-code="000660"]')!, { clientY: -1 });
  expect(memosByCell()).toEqual([["메모 반도체", "005930", "메모 2차전지", "000660", "086520", "메모 인터넷", "035420"]]);
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("접힌 메모는 Alt+↑↓로 숨은 종목과 함께 옮겨지고, 다른 메모도 접힌 종목을 가져가지 않는다", () => {
  seed(null);
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, collapsedWatchGroups: ["cell"] } }));
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.keyDown(memo("2차전지"), { key: "ArrowUp", altKey: true });
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => [g.id, g.symbols])).toEqual([["cell", ["086520"]], ["chip", ["005930", "000660"]], ["net", ["035420"]]]);
  fireEvent.keyDown(memo("반도체"), { key: "ArrowDown", altKey: true });
  expect(symbolsOf("cell")).toEqual(["086520", "005930"]);
  expect(useUiStore.getState().prefs.collapsedWatchGroups).toEqual([]);
});

test("접힌 메모를 옮기면 되돌리기를 내놓는다", () => {
  seed(null);
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, collapsedWatchGroups: ["cell"] } }));
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.keyDown(memo("2차전지"), { key: "ArrowUp", altKey: true });
  expect(useSelectionStore.getState().toast!.undo!.available()).toBe(true);
});

test("칸을 나눈 창에서 접힌 메모를 옮긴 것은 되돌리면 제자리로 간다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip", "cell"], ["net"]] });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, collapsedWatchGroups: ["cell"] } }));
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const before = memosByCell();
  fireEvent.keyDown(memo("2차전지"), { key: "ArrowUp", altKey: true });
  expect(memosByCell()).toEqual([["메모 2차전지", "메모 반도체", "005930", "000660"], ["메모 인터넷", "035420"]]);
  undoLast();
  expect(memosByCell()).toEqual(before);
});

test("원래 있던 빈칸에서 종목 찾기를 열었다가 닫아도 빈칸은 남는다", () => {
  seed(null);
  useWatchlistStore.setState((s) => ({ ...s, lists: s.lists.map((l) => ({ ...l, groups: [...l.groups, { id: "gap", name: "", symbols: [] }] })) }));
  renderWithProviders(<WatchPanel id={WINDOW} />);
  const list = useWatchlistStore.getState().lists[0]!;
  act(() => { searchAtEnd(list, { window: WINDOW, cell: 0, ids: list.groups.map((g) => g.id) }); });
  expect(useSelectionStore.getState().dialog).not.toBeNull();
  act(() => { useSelectionStore.setState({ dialog: null }); });
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.id)).toEqual(["chip", "cell", "net", "gap"]);
});

test("저장한 자리가 없는 배열에서 메모를 옮겨도 다른 칸의 메모는 제자리에 있다", () => {
  seed({ cols: 3, rows: 1, cells: [] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.keyDown(memo("반도체"), { key: "ArrowDown", altKey: true });
  expect(memosByCell()).toEqual([["005930", "메모 반도체", "000660"], ["메모 2차전지", "086520"], ["메모 인터넷", "035420"]]);
});

test("빈 칸에서 종목 찾기를 열었다가 그냥 닫으면 칸은 빈 채로 남는다", () => {
  seed({ cols: 2, rows: 2, cells: [["chip"], ["cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "칸 4에 종목 추가" }));
  act(() => { useSelectionStore.setState({ dialog: null }); });
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(3);
  expect(screen.getByRole("button", { name: "칸 4에 종목 추가" })).toBeTruthy();
});

test("종목 메뉴의 위에 빈칸/메모 추가는 그 줄 위에 빈칸을 넣고 글자 칸을 열며, 쓴 글자는 곧바로 메모가 된다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!);
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 빈칸/메모 추가" }));
  expect(memosByCell()[0]!.slice(0, 4)).toEqual(["메모 반도체", "005930", "빈칸", "000660"]);

  const input = screen.getByRole("textbox", { name: "메모 글자" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "관찰" } });
  fireEvent.click(screen.getByRole("button", { name: "별" }));
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("textbox", { name: "메모 글자" })).toBeNull();
  expect(memosByCell()[0]!.slice(0, 4)).toEqual(["메모 반도체", "005930", "메모 관찰", "000660"]);
  expect(useWatchlistStore.getState().lists[0]!.groups[1]).toMatchObject({ name: "관찰", icon: "star", symbols: ["000660"] });
});

test("메모를 지우면 아래 종목은 위에 붙고 되돌릴 수 있다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(memo("2차전지"));
  fireEvent.click(screen.getByRole("menuitem", { name: /^빈칸\/메모 지우기/ }));
  expect(memosByCell()).toEqual([["메모 반도체", "005930", "000660", "086520", "메모 인터넷", "035420"]]);
  expect(useSelectionStore.getState().toast).toMatchObject({ text: "지웠습니다. 종목은 그대로입니다" });
  expect(useSelectionStore.getState().toast?.undo?.available()).toBe(true);
});

test("위에 종목 추가는 고른 줄 앞을 넣을 곳으로 종목 찾기를 연다", () => {
  seed(null);
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>('li[data-code="000660"] [data-main]')!);
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 종목 추가…" }));
  expect(useSelectionStore.getState().putTarget).toMatchObject({ groupId: "chip", before: "000660" });
  act(() => { useSelectionStore.setState({ dialog: null }); });

  fireEvent.contextMenu(memo("인터넷"));
  fireEvent.click(screen.getByRole("menuitem", { name: "위에 종목 추가…" }));
  expect(useSelectionStore.getState().putTarget).toEqual({ listId: "L", groupId: "cell", above: "인터넷" });
});

test("빈 바닥의 메뉴는 칸 맨 아래에 빈칸/메모를 넣는다", () => {
  seed({ cols: 2, rows: 1, cells: [["chip"], ["cell", "net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.contextMenu(cellAt(0).querySelector<HTMLElement>("[data-watch-cell-tail]")!);
  fireEvent.click(screen.getByRole("menuitem", { name: "빈칸/메모 추가" }));
  expect(memosByCell()).toEqual([["메모 반도체", "005930", "000660", "빈칸"], ["메모 2차전지", "086520", "메모 인터넷", "035420"]]);
});

test("빈 칸의 종목 추가는 그 칸을 넣을 곳으로 종목 찾기를 연다", () => {
  seed({ cols: 2, rows: 2, cells: [["chip"], ["cell"], ["net"]] });
  renderWithProviders(<WatchPanel id={WINDOW} />);
  fireEvent.click(screen.getByRole("button", { name: "칸 4에 종목 추가" }));
  const { groupId } = useSelectionStore.getState().putTarget!;
  act(() => { useWatchlistStore.getState().put("L", "005930", groupId); });
  expect(memosByCell()[3]).toEqual(["005930"]);
});
